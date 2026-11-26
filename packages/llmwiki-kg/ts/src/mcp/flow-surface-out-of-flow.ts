/**
 * @file packages/llmwiki-kg/ts/src/mcp/flow-surface-out-of-flow.ts
 * @description The live tools the flow does NOT drive, with the reason each one is outside it -
 * plus the one operation whose surface text names two transports of two directions.
 *
 * ## Why this is its own module
 *
 * `flow-surface.ts` is the register, and it ran out of the size budget the house rule enforces
 * (`eslint.config.mjs`, `max-lines` 399 code lines) the moment the contradiction pair arrived: the
 * register had to describe a read AND a write for one operation, and those descriptions are DATA,
 * not comments, so they count against the budget. The split is by subject rather than by alphabet:
 * the register keeps the twelve operations, and everything that is explicitly NOT one of them lives
 * here.
 *
 * Nothing in this module imports the register, so the boundary stays one-way: `flow-surface.ts`
 * imports these two values and splices them in.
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
  " writer resolveContradictionFinding (same file); it writes the status and the instant and" +
  " applies nothing to the graph." +
  " Both shapes come from the same table: kg.semantic-contradiction writes a relationship pair and" +
  " kg.semantic-node-conflict / kg.semantic-type-mismatch write an entity. A Stack whose assessment" +
  " has stored nothing answers an empty array, and nothing is re-judged on the read path.";

/**
 * The contradiction resolver, declared out of flow for a reason that is NOT "it is not a step".
 *
 * `resolve_contradiction` is the WRITE half of `contradiction_cases` - its route is declared on that
 * operation's own `http.routes` - so the flow's one id owns it. `FlowTransport.mcp.tool` names ONE
 * registry entry per operation, and `contradiction_cases` names the reader, so the resolver has no
 * declaration of its own to sit in, and the parity guard (every registered tool must be a flow tool
 * or an out-of-flow tool) needs an accounting home for it. A second flow id would break the
 * twelve-id parity the wiki register also pins (`odd/tasks/node-contradiction-engine.md` L13).
 */
const CONTRADICTION_RESOLVER_OUT_OF_FLOW = {
  tool: "resolve_contradiction",
  reason:
    "The write half of contradiction_cases, declared here because the flow's MCP field names" +
    " one tool per operation rather than because it is outside the flow.",
} as const;

/**
 * Every registered tool the flow does not drive.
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
  CONTRADICTION_RESOLVER_OUT_OF_FLOW,
];
