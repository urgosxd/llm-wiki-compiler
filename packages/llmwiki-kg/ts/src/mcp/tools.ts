/**
 * @file packages/llmwiki-kg/ts/src/mcp/tools.ts
 * @description The tool registry advertised to MCP clients.
 *
 * Names, descriptions and input schemas are the discoverable contract: a client
 * picks tools by reading them, so the wording is part of the API.
 */

import type { Tool } from "@modelcontextprotocol/sdk/types.js";

// ============================================================
// Tool registry
// ============================================================

/**
 * How every graph tool describes the Stack argument it requires.
 *
 * The wording states both halves of the contract an LLM client has to read: the
 * argument is mandatory, and there is nothing behind it to supply one, so
 * omitting it is a refusal rather than "use whatever Stack is around".
 */
const REQUIRED_STACK_DESCRIPTION =
  "UUID of the Stack. Required: no default Stack is assumed and none is resolved from the environment.";

/**
 * How every graph tool describes the `domain` filter.
 *
 * Deliberately not "narrows the query": with `stackId` present the API resolves
 * the Stack by id and never looks `domain` up (`core/stack_resolver.ts`), so the
 * argument is forwarded as an additional filter and must not promise more.
 */
const OPTIONAL_DOMAIN_DESCRIPTION =
  "Optional domain slug of the Stack, forwarded alongside stackId as an additional filter; it never replaces stackId.";

/**
 * The disclosure every graph tool carries about the ontology's two classes.
 *
 * Both halves are mandatory and they travel together: the default is WIDE — a
 * relationship the ontology refused is stored and returned like any other — so a
 * client that reads no further must still be told that rejected items are there
 * AND that one argument removes them. A wide default nobody announced is a trap;
 * a flag nobody announced is not an escape hatch.
 */
const ONTOLOGY_CLASS_DISCLOSURE =
  "Ontology-rejected items are present by default." +
  " Pass accepted_only: true to remove them." +
  " A rejected item is marked REJECTED in this text: entities carry" +
  " properties.ontology_classification, traversal steps carry ontology_classification," +
  " and a relationship is matched against the Stack's graph projection, because AKS closes" +
  " the relationship object and it cannot carry the class itself." +
  " Never present a rejected item as a fact the ontology vouches for.";

/**
 * How every graph tool describes `accepted_only`.
 *
 * Named for what turning it ON does, which is the direction the human stated: the
 * default includes both classes and this narrows to the accepted ones. The type is
 * stated plain `boolean`, with no textual coercion: a client that passes the string
 * `"false"` would otherwise have it read as true.
 */
const ACCEPTED_ONLY_DESCRIPTION =
  "Optional boolean (default false). Rejected items are present by default;" +
  " set this to true to return accepted items only. A value that is not a boolean" +
  " is refused.";

/**
 * The `limit` description `list_stacks` advertises, worded once.
 *
 * Byte-identical to the wiki dimension's, because the two `list_stacks` tools share
 * one input schema (S3) and a client has to be able to build the same arguments for
 * either. The default lives here rather than in a `default` keyword: the wiki
 * dimension declares its `limit` as an optional integer without one, and two schemas
 * that advertise different keywords are two contracts again.
 */
const LIST_LIMIT_DESCRIPTION = "How many Stacks to return (default 50, max 200).";

/**
 * The `stackId` sentence BOTH dimensions state byte for byte.
 *
 * It is the half of the argument's meaning that does not depend on a dimension: the
 * argument marks an entry, it never filters the listing.
 */
const LIST_STACK_ID_SENTENCE =
  "Stack to treat as the current one. This does NOT narrow the listing — " +
  "it only decides which entry is marked isCurrent.";

/**
 * What this dimension adds to that sentence: it is bound to no Stack at all.
 *
 * The wiki deployment reads its Stack from the environment and marks that one when
 * the argument is omitted; this server reads no Stack from anywhere, so an omission
 * marks nothing. Saying so is the honest half of the shared contract, and stating the
 * wiki's rule here instead would advertise a binding that does not exist.
 */
const LIST_STACK_ID_TAIL = " Omit it to mark no entry current: this endpoint has no bound Stack.";

/**
 * The `lint_kg` description: what the tool serves, and the claims it may not overstate.
 *
 * `No LLM call, and nothing is written.` is the wiki dimension's sentence, unchanged — a client
 * that has read `lint_wiki` must not have to learn a second vocabulary for the same kind of
 * answer. Both halves are load-bearing: a finding reproduces from stored rows, and nothing the
 * tool returns is a repair already applied.
 *
 * The list of rules is deliberately NOT a promise that every rule fires. One axis ships as a
 * refusal always (S5) and one refuses only while nothing is declared acyclic (S7); the records
 * say so in their own `state` and `reason`, and a description implying nine measurements would
 * be the overclaim the refusal exists to prevent — a consumer reads the inventory first.
 *
 * ## The verdict and the threat, stated with both halves
 *
 * The answer carries a `verdict` beside the findings and the axes, and a finding may carry a
 * `threat`, so the sentence a client reads first has to name both — and then has to state the two
 * halves that keep it honest, which are the ones a reader is most likely to assume the other way.
 * The verdict is COMPUTED AND NOT ENFORCED here: this dimension commits entities and relationships
 * before it classifies them, so nothing on the ingest path reads THIS answer and a call blocks
 * nothing (S7). The blocking tier, by contrast, has NO PRODUCER on this branch: `kg.relationship-cycle`
 * reports a cycle over a relationship type the stored declaration calls acyclic at `MEDIUM`, because
 * nothing in this tree assumes the declared acyclicity, so a description claiming a producing rule
 * would advertise a refusal no shipped rule can reach — the mirror of the sentence that was true in
 * the last release and is false in this one. The contradiction engine is the rule being wired to
 * become the sole producer of that tier.
 */
const LINT_KG_DESCRIPTION =
  "Run the report-only lint over one AKS Knowledge Stack's graph. Returns the findings" +
  " (rule, severity, tier, class, subject, message, and an optional threat), the nine axis" +
  " records the graph health report serves - each with its count, the population it was measured" +
  " against, and either a populationLabel naming that population or the reason it could not be" +
  " measured - and a verdict saying what those findings decide about an ingest." +
  " The verdict is proceed, or review when a finding carries a HIGH threat; it is computed and" +
  " not enforced in this dimension, so a lint_kg call blocks nothing and no ingest reads it." +
  " A finding's threat is an optional classification its rule declares - HIGH, MEDIUM or LOW -" +
  " and a finding whose rule declares none takes the default its severity implies (info is LOW;" +
  " warning and error are MEDIUM). No rule produces HIGH today: kg.relationship-cycle," +
  " which classifies a cycle over a relationship type the Stack's ontology declares acyclic," +
  " reports it at MEDIUM because nothing in this tree assumes that declared acyclicity; the" +
  " contradiction engine is the rule being wired to become the sole producer of that tier." +
  " The rules judge orphan entities, entity pairs that share a source chunk with no relationship joining" +
  " them, entity and relationship types the index ontology does not declare, declared types no row uses," +
  " relationship domain and range violations, and cycles among the relationship types it declares acyclic;" +
  " type composition is measured into two of the records and emits no finding of its own. One of the nine" +
  " is always a refusal, not a count: duplicate identity is unrepresentable under this schema's unique" +
  " identity constraint. A second refuses only while the ontology declares no acyclic relationship type," +
  " and measures the declared types once one is declared; an axis whose declaration is missing is refused" +
  " with its reason too. A refused axis is never a clean zero. Every finding is deterministic." +
  " No LLM call, and nothing is written. " +
  REQUIRED_STACK_DESCRIPTION;

/**
 * The `accept_finding` description: the ONE graph tool whose sentence may not be the lint's.
 *
 * `No LLM call, and nothing is written.` is what every other tool in this registry says, and it is
 * exactly the claim this tool breaks: it is the repair path's surface, and it is the one writer in
 * this dimension. So the description states the four things a client must not have to infer — that
 * the id is validated and refused with a name rather than guessed at, that an acceptance is a
 * STORED decision, that nothing about the graph changes, and that a refusal is distinguishable from
 * an error — because a client that read this as "repair it" would report a finding as fixed when
 * only a decision was recorded.
 *
 * The `accepted`/`repaired` sentence is deliberately in the DESCRIPTION and not only in the
 * payload: it is the contract the store satisfies (S3), and a caller should read it before it
 * reads an answer. The `verified` sentence is here for S4's reason: an acceptance is not a verdict
 * about the graph, and a client must not read one as the other.
 */
const ACCEPT_FINDING_DESCRIPTION =
  "Record one findingId reported by lint_kg as accepted for the Stack." +
  " It recomputes the lint, looks the finding up by id, and stores the decision durably, so an" +
  " acceptance survives recompilation and is not reported again." +
  " It records a durable acceptance for the Stack and calls no model." +
  " It changes nothing about the graph: no entity, no relationship and no verified flag is touched." +
  " Every rule the lint can fire is accept-capable; a rule id this surface does not classify is" +
  " refused by name (unsupported_finding_rule:<rule>), an id the current report does not carry is" +
  " refused with finding_not_found, and an id that is not a kgf: id with malformed_finding_id:<id>." +
  " The answer is a JSON payload carrying outcome, findingId, rule, reason, findingCount and" +
  " acceptedCount in one fixed order: an accepted answer leaves findingCount at the report's own" +
  " length and sets acceptedCount to the Stack's stored total, so acceptedCount + 1 holds" +
  " literally, while a repaired finding would leave both unchanged and be absent from the next" +
  " report." +
  " Only the id crosses: this tool accepts no finding object, and takes no other argument." +
  " An id from another Stack or from an older report names no finding and is refused with" +
  " finding_not_found." +
  REQUIRED_STACK_DESCRIPTION;

/**
 * The `list_findings` description: the LIST, and the one thing it does not do.
 *
 * The distinction from `lint_kg` is the whole contract, so it is stated first: this tool answers the
 * findings and nothing else, while `lint_kg` answers a report (findings, verdict, axes) with the
 * Stack's acceptances applied. The last sentence says which surface to read for the narrowed view,
 * because a client that expected an acceptance to hide a finding here would otherwise report the
 * tool as broken rather than as narrower than the report.
 */
const LIST_FINDINGS_DESCRIPTION =
  "List the current lint findings of one AKS Knowledge Stack, as a JSON array of the finding" +
  " objects lint_kg also serves: id, rule, severity, tier, class, subject, message and an optional" +
  " threat. Each finding is deterministic and reproduces from stored rows." +
  " Unlike lint_kg this tool applies no acceptance filter and carries no verdict and no axis" +
  " records: it is the bare list, and it names findings this Stack has already accepted. Call" +
  " lint_kg for the report, which drops accepted findings and answers the decision they leave." +
  " An empty array means this Stack's lint reports nothing, which is a successful answer." +
  " No LLM call, and nothing is written. " +
  REQUIRED_STACK_DESCRIPTION;

/**
 * The `graph_health` description: the health report, and what it holds that `lint_kg` does not.
 *
 * The axis families are named because that is the difference a client chooses on: this answer is the
 * WHOLE report (attribution, staleness, endpoint integrity, class composition and the lint's own
 * axes), and it carries no findings.
 */
const GRAPH_HEALTH_DESCRIPTION =
  "Serve the graph health report of one AKS Knowledge Stack: a scope statement saying which graph" +
  " was measured in words, and one record per axis, in a fixed order - attribution, staleness," +
  " endpoint integrity, class composition, and the axes the lint measures over the same rows." +
  " Each record carries its axis id, its state, its count, the population it was measured against," +
  " and either a populationLabel naming that population or the reason it could not be measured; a" +
  " refusal is never a clean zero. Unlike lint_kg this report carries no findings and no verdict:" +
  " call lint_kg, or list_findings, for those. No LLM call, and nothing is written. " +
  REQUIRED_STACK_DESCRIPTION;

/**
 * The `kg_maintenance` description: the three operations, and the three things a caller must know.
 *
 * `mode` is a closed set and each value names the operation it runs, so a client reads the whole
 * contract from the schema. The three warnings are the ones a reader would otherwise assume the
 * other way: `prune` DELETES only when `confirm` is true and is the dry run without it, `confirm`
 * is ignored by the two modes that do not gate on it, and `reclassify` is refused when no
 * classifier is configured, because a sweep that decided nothing must not read as a clean one.
 */
const KG_MAINTENANCE_DESCRIPTION =
  "Run one maintenance operation over one AKS Knowledge Stack, chosen by mode, mirroring the three" +
  " HTTP maintenance endpoints of this dimension." +
  " mode reclassify re-decides the entities and relationships the Stack already holds against its" +
  " current type catalog and classifier, and answers counts of what it decided: selected, applied," +
  " changed, unchanged, refused_verified, preserved_after_failure, truncated; it is refused, never" +
  " silently empty, when the deployment has no classifier configured." +
  " mode prune reports the classification-log retention window for the Stack's preserved-after-failure" +
  " events: dryRun, retentionDays, cutoff, matchedCount, deletedCount, and DELETES only when confirm" +
  " is true; without it the call is the dry run the HTTP route also defaults to. Mode reclassify or" +
  " synthesize ignores confirm rather than refusing it, as those routes read none, and a confirm that" +
  " is not a boolean is refused. mode synthesize backfills missing entity descriptions and answers" +
  " entities_considered, entities_synthesized, entities_skipped." +
  " The two write modes call a model and can take a while; every mode answers a JSON document and" +
  " none of them changes the graph's verified flags. " +
  REQUIRED_STACK_DESCRIPTION +
  " Omit mode and the call is refused, naming the accepted values.";

/**
 * The `list_contradictions` description: the STORED contradictions, in both shapes, and nothing new.
 *
 * The field list is spelled out because it is the whole reason the tool exists: the table was
 * write-only, so a client could not name a single one of these columns. "Both shapes" is stated
 * because the two rules write the same table — an edge pair as `relationship`, a node as `entity` —
 * and a client that expected one tool per shape would look for a transport that does not exist.
 * The last sentence separates the empty answer from a refusal, as `list_findings` does.
 */
const LIST_CONTRADICTIONS_DESCRIPTION =
  "List the contradiction findings one AKS Knowledge Stack has STORED, as a JSON array of rows: findingId, rule, threat, tier, class, subject, message, evidenceFingerprint, status, runs, firstSeenAt and lastSeenAt." +
  " Both shapes come from one table - an edge pair as class relationship and a node as class entity - and nothing is re-judged: no LLM call is made and nothing is written." +
  " An empty array means no assessment stored a contradiction for this Stack, which is a successful answer. " +
  REQUIRED_STACK_DESCRIPTION;

/**
 * The `list_link_candidates` description: the proposed links, and the three things that make them
 * safe to act on.
 *
 * The read-only, deterministic, no-model sentence is stated because it is what tells a client this
 * is a measurement rather than a write, and the empty-array sentence is stated because a client
 * that read `[]` as a refusal would report the tool broken. `pageSlug` is named as a real page
 * address: a target with no cached page is not proposed at all, so every slug can be opened with
 * `GET /aks/v1/pages/:entity_name`.
 */
const LIST_LINK_CANDIDATES_DESCRIPTION =
  "Propose the page links one AKS Knowledge Stack's stored evidence supports, as a JSON array" +
  " ordered strongest first: pageSlug (the page address a reader could link to), entityId (that" +
  " target entity), anchorText (the quote the link would wrap), chunkRef" +
  " (<document_id>:<chunk_index> of the source chunk) and score (a structural value in [0, 1])." +
  " A candidate is offered only for an entity mentioned beside another in one source chunk whose" +
  " page is cached and whose pair no relationship row already joins, so a link the graph already" +
  " holds is never proposed again." +
  " The score is a function of stored structure alone: no model is called, nothing is embedded," +
  " and nothing is written, so the same Stack answers the same candidates twice." +
  " An empty array means this Stack's evidence supports no link, which is a successful answer. " +
  REQUIRED_STACK_DESCRIPTION;

/**
 * Where an operation's MCP inputSchema deliberately differs from its HTTP query schema.
 *
 * The two transports describe the same operation, so a difference between them is either
 * a bug or a decision. This table is how a decision stops being indistinguishable from an
 * omission: `mcp-tools.test.ts` derives the HTTP key list from `EntitiesQuery` and requires
 * every difference it finds to be named here, with the reason. `omitted` means HTTP reads
 * the key and MCP does not accept it; `stricter` means MCP requires something HTTP does
 * not. A field that agrees on both sides is named by neither, and a stale entry fails the
 * same test — so the table cannot drift away from the schemas it describes.
 */
export const MCP_INPUT_SCHEMA_DIVERGENCES: Record<
  string,
  readonly { readonly field: string; readonly kind: "omitted" | "stricter"; readonly reason: string }[]
> = {
  get_entities: [
    {
      field: "classification_state",
      kind: "omitted",
      reason:
        "the MCP get_entities handler (mcp/handlers.ts getEntities) does not read" +
        " classification_state, so declaring it here would advertise input that is silently" +
        " dropped",
    },
    {
      field: "stackId",
      kind: "stricter",
      reason:
        "checkedStackArgs (mcp/handlers.ts) refuses a call without stackId, while the HTTP" +
        " query surface declares stackId nullable with a null default",
    },
  ],
};

/**
 * The tool definitions advertised by `list_tools()`.
 *
 * Descriptions and JSON-Schema fragments are part of the client-facing contract:
 * an LLM client picks tools by reading them, so a reworded description is a
 * behavior change even though no test would call it one.
 *
 * `required` names `stackId` on every graph tool — the Stack is only ever
 * the argument, never a default and never a fallback, so the schema says so out
 * loud instead of letting a call arrive without one. It stays absent for
 * `list_stacks`, which discovers Stacks: its two arguments are optional by
 * decision, so `required` is not published at all rather than published empty.
 * `kg_maintenance` adds `mode` to that list, in that order: the Stack first, then
 * the operation, which is also the order the tool checks them in.
 */
export const MCP_TOOLS: readonly Tool[] = [
  {
    name: "query_stack",
    description:
      "Run a natural-language query against a compiled AKS Knowledge Stack. Returns the relevant entities, their relationships, the reasoning the model used to select them, and a confidence rating. Use this when you need to find domain knowledge by description, not by exact entity name. " +
      ONTOLOGY_CLASS_DISCLOSURE,
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "The natural-language question",
        },
        domain: {
          type: "string",
          description: OPTIONAL_DOMAIN_DESCRIPTION,
        },
        stackId: {
          type: "string",
          description: REQUIRED_STACK_DESCRIPTION,
        },
        max_entities: {
          type: "integer",
          description: "Maximum number of entities to return (default 8)",
          default: 8,
        },
        accepted_only: {
          type: "boolean",
          description: ACCEPTED_ONLY_DESCRIPTION,
          default: false,
        },
      },
      required: ["query", "stackId"],
    },
  },
  {
    name: "traverse_stack",
    description:
      "Traverse a Knowledge Stack starting from a named entity, following typed relationships up to max_depth hops away. Returns the chain of relationships found. Use this when you know the starting entity and want to explore its neighborhood in the graph. " +
      ONTOLOGY_CLASS_DISCLOSURE,
    inputSchema: {
      type: "object",
      properties: {
        start: {
          type: "string",
          description: "Name of the starting entity",
        },
        domain: {
          type: "string",
          description: OPTIONAL_DOMAIN_DESCRIPTION,
        },
        stackId: {
          type: "string",
          description: REQUIRED_STACK_DESCRIPTION,
        },
        max_depth: {
          type: "integer",
          description: "Maximum hops from the starting entity (default 2)",
          default: 2,
        },
        relationship_types: {
          type: "string",
          description:
            "Optional comma-separated list of relationship types to follow (e.g. 'requires,triggers')",
        },
        accepted_only: {
          type: "boolean",
          description: ACCEPTED_ONLY_DESCRIPTION,
          default: false,
        },
      },
      required: ["start", "stackId"],
    },
  },
  {
    name: "get_entities",
    description:
      "List the compiled entities in a Knowledge Stack, with optional filtering by type and confidence threshold. Use this for inventory questions like 'what does this Stack know about?' or to find entities by type. " +
      ONTOLOGY_CLASS_DISCLOSURE,
    inputSchema: {
      // Declared differences from the HTTP `EntitiesQuery` are in
      // `MCP_INPUT_SCHEMA_DIVERGENCES` above, with their reasons: `classification_state` is
      // HTTP-only because this tool's handler never reads it, and `stackId` is required here
      // while the HTTP query surface declares it nullable. Everything else agrees.
      type: "object",
      properties: {
        domain: {
          type: "string",
          description: OPTIONAL_DOMAIN_DESCRIPTION,
        },
        stackId: {
          type: "string",
          description: REQUIRED_STACK_DESCRIPTION,
        },
        type: {
          type: "string",
          description: "Filter by entity type (e.g. 'Process', 'System')",
        },
        min_confidence: {
          type: "number",
          description: "Minimum confidence (0.0-1.0)",
          default: 0.0,
          minimum: 0,
          maximum: 1,
        },
        limit: {
          type: "integer",
          description: "Maximum entities to return (default 100, max 1000)",
          default: 100,
          minimum: 1,
          maximum: 1000,
        },
        accepted_only: {
          type: "boolean",
          description: ACCEPTED_ONLY_DESCRIPTION,
          default: false,
        },
      },
      required: ["stackId"],
    },
  },
  {
    name: "list_stacks",
    description:
      "List the Knowledge Stacks available on this AKS server, most recently updated first, as a JSON document of the form {stacks, count}. Each entry carries id, name, domain, description, scope, compilationStrategy, synthesizeDescriptions, createdAt, updatedAt and isCurrent. Use this when the user hasn't specified which Stack to query and you need the ids that are available. The optional stackId does NOT narrow the listing: it only decides which entry is marked isCurrent, and this endpoint has no bound Stack, so omitting it marks no entry current.",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          description: LIST_LIMIT_DESCRIPTION,
          type: "integer",
          minimum: 1,
          maximum: 200,
        },
        stackId: {
          description: `${LIST_STACK_ID_SENTENCE}${LIST_STACK_ID_TAIL}`,
          type: "string",
        },
      },
      $schema: "http://json-schema.org/draft-07/schema#",
    },
  },
  {
    name: "lint_kg",
    description: LINT_KG_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        stackId: {
          type: "string",
          description: REQUIRED_STACK_DESCRIPTION,
        },
      },
      required: ["stackId"],
    },
  },
  {
    name: "accept_finding",
    description: ACCEPT_FINDING_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        stackId: {
          type: "string",
          description: REQUIRED_STACK_DESCRIPTION,
        },
        findingId: {
          type: "string",
          description:
            "The `kgf:` id one lint_kg finding carried. Required: it is the ONLY value that" +
            " crosses from the report to this surface, so the finding itself is recomputed from" +
            " the Stack's stored rows and never received.",
        },
      },
      required: ["stackId", "findingId"],
    },
  },
  {
    name: "list_findings",
    description: LIST_FINDINGS_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        stackId: {
          type: "string",
          description: REQUIRED_STACK_DESCRIPTION,
        },
      },
      required: ["stackId"],
    },
  },
  {
    name: "graph_health",
    description: GRAPH_HEALTH_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        stackId: {
          type: "string",
          description: REQUIRED_STACK_DESCRIPTION,
        },
      },
      required: ["stackId"],
    },
  },
  {
    name: "kg_maintenance",
    description: KG_MAINTENANCE_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        stackId: {
          type: "string",
          description: REQUIRED_STACK_DESCRIPTION,
        },
        mode: {
          type: "string",
          enum: ["reclassify", "prune", "synthesize"],
          description:
            "Which maintenance operation to run. Required, and one of exactly three values:" +
            " reclassify (re-decide the Stack's stale classifications; refused when no classifier is" +
            " configured), prune (report the classification-log retention window and delete what it" +
            " matched only when confirm is true, else the dry run) or synthesize (backfill missing" +
            " entity descriptions).",
        },
        confirm: {
          type: "boolean",
          description:
            "Delete rather than report. Read only by mode prune: false, the default, is the dry run," +
            " and true performs the deletion that run describes. Mode reclassify or synthesize ignores" +
            " it, because those HTTP routes read no confirm either. A value that is not a boolean is" +
            " refused by name and nothing runs.",
          default: false,
        },
      },
      required: ["stackId", "mode"],
    },
  },
  {
    name: "list_link_candidates",
    description: LIST_LINK_CANDIDATES_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: {
        stackId: {
          type: "string",
          description: REQUIRED_STACK_DESCRIPTION,
        },
      },
      required: ["stackId"],
    },
  },
  {
    name: "list_contradictions",
    description: LIST_CONTRADICTIONS_DESCRIPTION,
    inputSchema: {
      type: "object",
      properties: { stackId: { type: "string", description: REQUIRED_STACK_DESCRIPTION } },
      required: ["stackId"],
    },
  },
];
