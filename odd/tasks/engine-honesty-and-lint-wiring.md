# engine-honesty-and-lint-wiring

Make the semantic contradiction engine honest about HIGH and reachable through the KG linter, adjust the flow vocabulary, and fix one stale tool count. Cost work on the engine is explicitly deferred.

## Specs

S1 — The KG lint pass calls the semantic engine, so engine findings are reachable through the linter's own surfaces instead of only through the post-compile response. User: "1 llama el linter en kg a el engine".

S2 — The pending text batch is deliberately ignored, not forgotten. It covers `THE_HIGH_BLOCK_AND_ITS_HOLD` in both registers, `docs/kg-mcp.md:359-369`, the wiki register's `NO_CONTRADICTION_CASE_TRANSPORT`, and the tautological pin at `packages/api/src/parity/flow-surface-evidence-citation.test.ts:98`. User: "2 ignora".

S3 — HIGH stops being stamped unconditionally: the threat follows the judgement, the model's confidence, classification and explanation are persisted instead of dropped before the store, and a candidate the severity gate rejects is recorded rather than silently discarded. User: "3 arregla".

S4 — Engine cost is deferred, not closed: the engine still has to become economical. User: "4 todavia por ver se tiene que mejorar el engine para que sea economico".

S5 — The flow vocabulary must declare `resolve_contradiction` as part of `contradiction_cases` instead of listing it out of flow. User: "5 ajustar".

S6 — One stale served-tool count must be corrected. User: "6 corrigir".

## Tasks

- T1 — Flow vocabulary carries both contradiction tools on one operation, and the stale count in `packages/api/src/host/mcp-http.test.ts:9` is corrected (S5, S6). Route: inline parent. Commit: d21315de.
- T2 — HIGH follows the judgement: threat derived, confidence/classification/explanation persisted, rejected candidates recorded (S3). Route: inline parent. Commit: pending.
- T3 — The KG linter calls the engine, with the verdict restricted to the deterministic tier so a semantic judgement is reported and never blocks (S1). Route: inline parent. Commit: pending.

## Log

L1 — User, verbatim: "1 llama el linter en kg a el engine 2 ignora 3 arregla 4 todavia por ver se tiene que mejorar el engine para que sea economico 5 ajustar 6 corrigir"

L2 — Decision (parent): T2 lands BEFORE T3, because wiring the engine into the linter while `threat: "HIGH"` is stamped unconditionally (`core/lint/semantic-contradiction.ts:139`) would make `lintVerdict` (`packages/foundation/src/lint-verdict.ts:117`) answer `review` for every judged contradiction, `refuseUnlessClear` would throw, and every semantic contradiction would block the compile with 409 — destroying the post-commit reporting design.

L3 — Decision (parent): when the linter composes the engine, the verdict considers ONLY `tier === "deterministic"`. A provider judgement is reported and never blocks; that is what makes "HIGH requires human review" true without turning a paid model answer into a structural refusal.

L4 — Decision (user): S2 is an explicit deferral. The text batch stays untouched and must not be treated as done.

L5 — Decision (T1, S5): the MCP transport is PLURAL now. `FlowTransport`'s present side declares `tools: readonly string[]` instead of `tool: string`, for the reason `routes` is already plural one side over: one operation can be served by several routes, and for the same reason by several tools. The singular field is DELETED rather than kept beside the plural one, because two ways to say "served over MCP" is exactly how the two registers drift apart, and the field name is `tools` — the plural of the word the register already used, so a reader who knew the old shape learns the new one by reading the declaration. `contradiction_cases` declares `list_contradictions` and `resolve_contradiction` together, and the `KG_OUT_OF_FLOW_TOOLS` entry for the resolver is deleted: it was the register apologising for a singular field, not an observation that the write half is outside the flow. Every other declaration migrated mechanically (`tool: "x"` → `tools: ["x"]`) — six in the graph register, six in the wiki register — and the wiki register's `contradiction_cases` MCP side stays ABSENT with `NO_CONTRADICTION_CASE_TRANSPORT`, untouched (S2). The parity suite resolves every declared tool against the real registry per tool instead of per operation, and gains one pin requiring a `present` MCP side to name at least one tool, so the guarantee that widened is the one that got stronger; `flow-surface-contradictions.test.ts` inverted its old pin — the resolver is a registry entry declared ON the operation and OUT of `outOfFlow` nowhere.

L6 — Evidence (T1, S6): the real count is **16**, and it is read from the composition that suite injects rather than from the union. `mcpFactory` (packages/api/src/host/mcp-http.test.ts) hands `startHost` a `createWikiMcpServer` (packages/wiki/src/mcp/server.ts:71, names declared at packages/wiki/src/mcp/tool-names.ts), and that server's registered set is the 16 `WIKI_MCP_TOOL_NAMES` — MEASURED, not counted by eye: `_registeredTools` holds 16 keys for `createWikiMcpServer` and 27 for `createUnionMcpServer`, and 27 is `runHost`'s production union (packages/api/src/host/mcp-union.ts: 16 wiki + 12 graph − the one shared `list_stacks`), which is NOT what this suite's endpoint serves. The prose now names the factory it is counting instead of leaving a bare digit to rot. Nothing else in the file changed; it is prose only, so its evidence is the measured set plus the suite it already asserts (`tools/list` equals the `createWikiMcpServer` names), which stays green.
