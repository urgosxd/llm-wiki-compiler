/**
 * @file packages/llmwiki-kg/ts/src/mcp/tool-description.ts
 * @description The one sentence every graph tool uses to describe the Stack argument it requires.
 *
 * ## Why it is its own module
 *
 * It used to live inside `tools.ts`, where it is still the only production consumer through the
 * entries registered there. It moved here because the contradiction tools grew into their own
 * registry slice (`./contradiction-tools.ts`) and both halves must describe `stackId` in the SAME
 * words: a client reads these descriptions to decide what to send, so two copies of the sentence
 * would be two answers to one question. Splitting the constant into a module of its own keeps the
 * dependency one-way — `tools.ts` and the slice both import from here, and neither imports the
 * other — instead of a cycle through the registry.
 */
export const REQUIRED_STACK_DESCRIPTION =
  "UUID of the Stack. Required: no default Stack is assumed and none is resolved from the environment.";
