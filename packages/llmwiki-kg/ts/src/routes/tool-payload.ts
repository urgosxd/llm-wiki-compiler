/**
 * @file packages/llmwiki-kg/ts/src/routes/tool-payload.ts
 * @description Unwrapping an MCP tool's answer so the `/stacks` routes can serve it as an HTTP body.
 *
 * ## Why this is its own module
 *
 * It used to live inside `stacks.ts`, where it is still the only production caller. It moved here
 * because the router's own size budget had no room left for the contradiction route, and because
 * the rule it states — the HTTP body IS the tool's payload, never its transport envelope — is
 * about the two transports rather than about the stacks resource. Nothing here imports the router,
 * so the boundary is one-way.
 *
 * ## What it refuses, and why that is not a caller's mistake
 *
 * `isError` is refused rather than parsed: the tools use it for ARGUMENT errors, and every route
 * that calls this validates its arguments before calling them, so an error result here means the
 * route's guards and the tool's own disagree — an invariant failure, not a bad request.
 */
/**
 * The object an MCP tool answered with, unwrapped from its transport envelope.
 *
 * Both twins (`lint_kg`, `accept_finding`) and the contradiction reader answer ONE JSON payload
 * inside `{content: [{type: "text", text}]}`, which is the MCP transport's requirement and not part
 * of the answer. The HTTP body IS that payload (S4): a client that already reads the tool's answer
 * must not have to learn a second envelope, and one serialisation is what keeps the two transports
 * from drifting.
 *
 * @param result - The tool result, as returned.
 * @returns The payload it carries.
 */
export function toolPayload(result: {
  readonly content?: readonly { readonly type?: string; readonly text?: string }[];
  // `| undefined` is required, not stylistic: `exactOptionalPropertyTypes` is on in this
  // package's build config, and the tool result this receives (the MCP SDK's `CallToolResult`)
  // declares `isError?: boolean | undefined`. Without it the call sites are TS2379, "consider
  // adding 'undefined' to the types of the target's properties".
  readonly isError?: boolean | undefined;
}): unknown {
  const [first] = result.content ?? [];
  if (result.isError === true || first?.text === undefined) {
    throw new Error("an MCP twin answered an error result for a request this route validated");
  }
  return JSON.parse(first.text) as unknown;
}
