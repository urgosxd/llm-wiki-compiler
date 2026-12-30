/**
 * @file packages/llmwiki-kg/ts/src/mcp/flow-surface-out-of-flow.ts
 * @description The live tools the flow does NOT drive, with the reason each one is outside it -
 * plus the one operation whose surface text names two transports of two directions, and the one
 * out-of-flow ROUTE group that arrived after the register hit its size ceiling.
 *
 * ## Why this is its own module
 *
 * `flow-surface.ts` is the register, and it ran out of the size budget the house rule enforces
 * (`eslint.config.mjs`, `max-lines` 399 code lines) the moment the contradiction pair arrived: the
 * register had to describe a read AND a write for one operation, and those descriptions are DATA,
 * not comments, so they count against the budget. The split is by subject rather than by alphabet:
 * the register keeps the twelve operations, and everything that is explicitly NOT one of them lives
 * here. That budget is also why {@link KG_OUT_OF_FLOW_ROUTE_GROUPS} is declared here and spliced
 * into the register's own group list: the register was at 399 code lines, one short of a violation,
 * and a group written inline pushed it over.
 *
 * Nothing in this module imports the register, so the boundary stays one-way: `flow-surface.ts`
 * imports these three values and splices them in.
 */

/**
 * What serves `contradiction_cases` in this dimension, on both transports and in both directions.
 *
 * The word "cases" is the flow's; the ROWS are `kg_contradiction_findings`, the table the semantic
 * engine writes in a second transaction after the compile commits. Until unit T4 nothing read that
 * table back in production — `readContradictionFindings` had no caller and `mcp/contradictions.ts`
 * did not exist — so the operation was declared unreachable on both transports, truthfully at the
 * time and a lie the moment the reader landed. Unit T5 added the other direction: the verdict a
 * human reaches about one of those rows (T5, `odd/tasks/node-contradiction-engine.md` S6).
 *
 * Both shapes arrive through the one reader: an edge pair as `class: "relationship"` and a node as
 * `class: "entity"`.
 */
export const CONTRADICTION_SURFACE =
  "Both transports serve the STORED contradiction findings of one Stack, through ONE reader:" +
  " readContradictionFindings (packages/llmwiki-kg/ts/src/core/lint/contradiction-store.ts) behind" +
  " list_contradictions (packages/llmwiki-kg/ts/src/mcp/contradictions.ts) and its HTTP twin" +
  " GET /stacks/:stackId/contradictions" +
  " (packages/llmwiki-kg/ts/src/routes/stacks-contradictions.ts). A human's verdict about one of" +
  " those rows is recorded by resolve_contradiction" +
  " (packages/llmwiki-kg/ts/src/mcp/resolve-contradiction.ts) over MCP and by" +
  " POST /stacks/:stackId/contradictions/:findingId/resolve over HTTP, through the store's ONE" +
  " writer resolveContradictionFinding (same file), with the refuted verdict's act in" +
  " core/lint/contradiction-refutation.ts: six verdicts write only the status and the instant and" +
  " apply nothing to the graph, while refuted retires the named relationship side(s) by appending" +
  " EdgeRetired and ResolutionRecorded to the log and leaves an open HIGH block open." +
  " The QUARANTINE the grave ones open is answerable on both transports too: list_contradiction_blocks" +
  " (packages/llmwiki-kg/ts/src/mcp/contradiction-blocks.ts) reads the blocks a HIGH judgement" +
  " opened through readContradictionBlocks" +
  " (packages/llmwiki-kg/ts/src/core/lint/contradiction-quarantine-store.ts), and" +
  " resolve_contradiction_block records the one-way justified/rejected verdict through the same" +
  " file's resolveContradictionBlock; their HTTP twins are GET /stacks/:stackId/contradiction-blocks" +
  " and POST /stacks/:stackId/contradiction-blocks/:token/resolve" +
  " (packages/llmwiki-kg/ts/src/routes/stacks-contradiction-blocks.ts). A block is recorded and" +
  " answerable, and it is ENFORCED: while it stands unjustified the entity and relationship rows it" +
  " names stop being served by query_stack, traverse_stack, get_entities, GET" +
  " /domain/kg/stacks/:stackId/graph and POST /aks/v1/context, through ONE predicate" +
  " (packages/llmwiki-kg/ts/src/core/lint/contradiction-quarantine-filter.ts); justifying it serves" +
  " them again, and rejecting it keeps them hidden." +
  " Both shapes come from the same table: kg.semantic-contradiction writes a relationship pair and" +
  " kg.semantic-type-mismatch writes an entity. A Stack whose assessment" +
  " has stored nothing answers an empty array, and nothing is re-judged on the read path.";

/**
 * Every registered tool the flow does not drive.
 *
 * `resolve_contradiction` is NOT here: it is the write half of `contradiction_cases`, and an
 * operation's MCP side declares a LIST of tools, so the resolver lives on the operation it belongs
 * to. It used to sit in this list, with a reason that admitted it was not outside the flow at all —
 * which was the register apologising for a singular field instead of naming the tools it served.
 *
 * Frozen by the register when it is spliced in, not here: one place freezes, so a reader can see
 * that the whole register is immutable at the point the register is built.
 */
export const KG_OUT_OF_FLOW_TOOLS: readonly { readonly tool: string; readonly reason: string }[] = [
  {
    tool: "query_stack",
    reason:
      "Reads the graph the flow already produced (a query over entities and relationships); it" +
      " inspects flow output and is not a step that produces, lints or decides anything.",
  },
  {
    tool: "traverse_stack",
    reason:
      "Walks relationships from a starting entity; a read path over the stored graph, not a" +
      " flow operation.",
  },
  {
    tool: "get_entities",
    reason:
      "Looks entities up by name or filter; a read path over the stored graph, not a flow" +
      " operation.",
  },
  {
    tool: "list_stacks",
    reason:
      "Stack provisioning and discovery: stacks are created and listed so a flow can be run" +
      " against one, which is setup rather than a step of the ingest to findings flow.",
  },
  {
    tool: "list_link_candidates",
    reason:
      "Proposes page links from the Stack's stored evidence: a read path over the rows the flow already produced, not a step.",
  },
  {
    tool: "contradiction_veracity",
    reason:
      "Counts the contradiction verdict rows the flow already produced, per Stack, by classification," +
      " severity band and rule, and refuses a Stack whose population is empty" +
      " (packages/llmwiki-kg/ts/src/mcp/contradiction-veracity.ts): an aggregate read over stored" +
      " rows, not a step that produces, lints or decides anything.",
  },
  {
    tool: "retire_relationship",
    reason:
      "Retires one live relationship row by APPENDING ONE EdgeRetired event through the log and the" +
      " single projector (packages/llmwiki-kg/ts/src/mcp/retire-relationship.ts): a narrow override" +
      " of an extraction, not a step of the ingest-to-findings flow and never a delete.",
  },
  {
    tool: "supersede_relationship",
    reason:
      "Marks one live relationship row replaced by APPENDING ONE EdgeSuperseded event through the log" +
      " and the single projector (packages/llmwiki-kg/ts/src/mcp/supersede-relationship.ts): a narrow" +
      " override of an extraction, not a step of the ingest-to-findings flow and never a delete.",
  },
  {
    tool: "supersede_document",
    reason:
      "Marks one live document row replaced by APPENDING ONE DocumentSuperseded event and writing that" +
      " row's mark in the same transaction (packages/llmwiki-kg/ts/src/mcp/supersede-document.ts): a" +
      " narrow override of an extraction one grain up, not a step of the ingest-to-findings flow and never" +
      " a delete — in that same transaction it reconciles the subjects ONLY this document attributed," +
      " retiring them with the act's reason and actor while a subject another document still attributes" +
      " keeps living on that attribution.",
  },
  {
    tool: "replace_document",
    reason:
      "Replaces a document's bytes in place under the same documentId through the PUT's own shared" +
      " core (packages/llmwiki-kg/ts/src/routes/documents/replace-core.ts): re-chunks, re-extracts and" +
      " reconciles the graph subjects the source no longer states — the MCP twin of" +
      " PUT /stacks/:stackId/documents/:documentId, a correction of an ingested source rather than a" +
      " step of the ingest-to-findings flow, and never a delete.",
  },
];

/**
 * The out-of-flow ROUTE groups the register splices, declared here for the reason the header gives:
 * the register sits one code line under the `max-lines` ceiling, and a group written inline took it
 * over. `as const` keeps each method a literal, which is what the register's own `FlowRoute` type
 * requires, so the boundary stays one-way — this module never imports the register's types.
 */
export const KG_OUT_OF_FLOW_ROUTE_GROUPS = [
  {
    routes: [{ method: "GET", path: "/stacks/:stackId/contradiction-veracity" }],
    reason:
      "The derived veracity view" +
      " (packages/llmwiki-kg/ts/src/routes/stacks-contradiction-veracity.ts): an aggregate over the" +
      " verdict rows the flow already produced, not a step of it — its MCP twin" +
      " contradiction_veracity is declared out of flow for the same reason.",
  },
  {
    routes: [
      { method: "POST", path: "/stacks/:stackId/relationships/:relationshipId/retire" },
    ],
    reason:
      "The HTTP twin of retire_relationship" +
      " (packages/llmwiki-kg/ts/src/routes/stacks-relationship-retirement.ts): retires one" +
      " relationship row by event, an override of an extraction and not a step of the flow — its MCP" +
      " twin retire_relationship is declared out of flow for the same reason.",
  },
  {
    routes: [
      { method: "POST", path: "/stacks/:stackId/relationships/:relationshipId/supersede" },
    ],
    reason:
      "The HTTP twin of supersede_relationship" +
      " (packages/llmwiki-kg/ts/src/routes/stacks-relationship-supersession.ts): marks one" +
      " relationship row replaced by event, an override of an extraction and not a step of the flow —" +
      " its MCP twin supersede_relationship is declared out of flow for the same reason.",
  },
  {
    routes: [{ method: "PUT", path: "/stacks/:stackId/documents/:documentId" }],
    reason:
      "Replacing a source in place" +
      " (packages/llmwiki-kg/ts/src/routes/documents/replace.ts): swaps a document's bytes for a" +
      " new version under the same documentId, re-chunks and re-extracts them, and reconciles the" +
      " graph subjects the document no longer states — a correction of an ingested source, not a" +
      " step of the ingest-to-findings flow, and never a delete.",
  },
  {
    routes: [{ method: "POST", path: "/stacks/:stackId/documents/:documentId/supersede" }],
    reason:
      "The HTTP twin of supersede_document" +
      " (packages/llmwiki-kg/ts/src/routes/stacks-document-supersession.ts): marks one document row" +
      " replaced by event and writes that row's mark in the same transaction, an override of an" +
      " extraction one grain up and not a step of the flow — its MCP twin supersede_document is" +
      " declared out of flow for the same reason.",
  },
  {
    routes: [{ method: "GET", path: "/stacks/:stackId/relationships" }],
    reason:
      "The read-only relationship list" +
      " (packages/llmwiki-kg/ts/src/routes/stacks-relationships-list.ts): serves the edge identity" +
      " and the retire/supersede marks the flow already stored, a read path over the graph rather" +
      " than a step that produces, lints or decides anything.",
  },
  {
    routes: [{ method: "POST", path: "/stacks/:stackId/contradictions/prose-audit" }],
    reason:
      "The explicit whole-Stack prose backfill audit" +
      " (packages/llmwiki-kg/ts/src/routes/stacks-prose-audit.ts): runs the prose pass over every" +
      " wiki page claim of one Stack against its cited source spans, an explicit audit rather than a" +
      " step of the ingest-to-findings flow, and it has no MCP twin — the exact-twenty-one tool" +
      " registry stays untouched.",
  },
  {
    routes: [{ method: "POST", path: "/stacks/:stackId/compile-kg" }],
    reason:
      "The whole-stack KG compile" +
      " (packages/llmwiki-kg/ts/src/routes/ingest/compile-kg.ts): runs the compile phase for" +
      " every live document of one Stack in a single request. Its MCP twin compile_kg" +
      " (packages/llmwiki-kg/ts/src/mcp/compile-kg.ts) mirrors this route through its own exported" +
      " handler; the route stays a batch convenience over the per-document compile route rather" +
      " than a step of the ingest-to-findings flow.",
  },
] as const;
