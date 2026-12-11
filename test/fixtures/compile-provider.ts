/**
 * @file test/fixtures/compile-provider.ts
 * @description Stub the THREE provider calls a compile makes, in one place, so every
 * compile-path test that needs a model answers the same calls the same way.
 *
 * WHY A FIXTURE. A compile reaches the provider for extraction (a tool call), for page
 * rendering (a completion) and -- once the reference review is wired into the pipeline
 * -- for one link verdict per earlier-page candidate (another tool call on the same
 * prototype method). Each caller used to restate that dispatch, and the copies drifted.
 * The dispatch lives here once; a case supplies only its answers.
 *
 * ROUTE ON THE PROMPT, NOT ON A TITLE. The extraction prompt also carries the existing
 * wiki index, so it mentions every title compiled so far. An extractor that branches on
 * `system.includes("<title>")` therefore answers for whichever title happens to be in
 * the index, which is why the stub's caller routes on the SOURCE TEXT instead.
 */

import { vi } from "vitest";
import { AnthropicProvider } from "../../packages/wiki/src/providers/anthropic.js";

/** The answers one compile-path case gives the provider. */
export interface CompileProviderAnswers {
  /** Extraction tool-call answer, chosen from the system prompt. */
  extraction: (system: string) => string;
  /** Page-render completion, chosen from the system prompt. */
  body: (system: string) => string;
  /**
   * Reference-review answer, chosen from the review prompt's system text. Omitted means
   * the stage never reaches the model, which is itself worth asserting: a run with no
   * candidate mention must not pay for a call.
   */
  review?: (system: string) => string;
  /**
   * Category-assignment answer, chosen from the assignment prompt's system text.
   * Omitted means a run that proposes no categories, which is the shape a project
   * without categories has: the stage runs and writes nothing.
   */
  categories?: (system: string) => string;
}

/**
 * The tool-call answer that extracts the given concept titles from ANY source.
 *
 * Shared because every compile-path case that needs an extraction otherwise restates the
 * same `{concepts: [...]}` payload, and those copies drift one field at a time. The summary
 * is derived from the title so a case never has to keep two literals in sync.
 *
 * @param titles - Concept titles the extraction should report.
 * @returns The JSON body the extraction tool call answers with.
 */
export function extractionAnswer(titles: readonly string[]): string {
  return JSON.stringify({
    concepts: titles.map((title) => ({
      concept: title, summary: `Summary of ${title}.`, is_new: true,
    })),
  });
}

/**
 * Install the stub on both provider methods a compile uses.
 *
 * @param answers - What each call should return.
 */
export function stubCompileProvider(answers: CompileProviderAnswers): void {
  vi.spyOn(AnthropicProvider.prototype, "toolCall").mockImplementation(
    async (system: string, _messages, tools) => {
      if (tools[0]?.name === "judge_reference") return answers.review?.(system) ?? "";
      if (tools[0]?.name === "assign_categories") return answers.categories?.(system) ?? "";
      return answers.extraction(system);
    },
  );
  vi.spyOn(AnthropicProvider.prototype, "complete").mockImplementation(
    async (system: string) => answers.body(system),
  );
}

/**
 * The title a page-generation prompt says it is writing about.
 *
 * Shared because every case that renders pages has to route on it: the prompt names ONE concept,
 * and a case that matched titles itself would restate the prompt's shape and drift from it.
 *
 * @param system - The generation call's system prompt.
 * @returns The concept title, or the empty string when the prompt does not name one.
 */
export function writingAbout(system: string): string {
  return /Concept to write about: "([^"]+)"/.exec(system)?.[1] ?? "";
}

/** Everything a row-backed compile case has to answer, with the routing this file owns. */
export interface WikiCompileAnswers {
  /** One rendered body per concept, keyed by the title the generation prompt carries. */
  readonly bodies: Readonly<Record<string, string>>;
  /** The concept one source's text extracts; the case owns the markers it stages. */
  readonly conceptOf: (system: string) => string;
  /** The model's report on whether the extracted concept is new; defaults to `true`. */
  readonly isNew?: boolean;
}

/**
 * Install the provider environment AND the stub a row-backed compile case needs.
 *
 * The three `vi.stubEnv` calls and the two dispatch arrows are the same in every such case, and
 * restating them per file made three copies that drifted. A case supplies only the answers it
 * knows; the routing and the environment live here.
 *
 * @param answers - What each concept renders, and how a source's text extracts.
 */
export function stubWikiCompile(answers: WikiCompileAnswers): void {
  vi.stubEnv("LLMWIKI_PROVIDER", "anthropic");
  vi.stubEnv("ANTHROPIC_API_KEY", "offline-key");
  vi.stubEnv("LLMWIKI_EMBEDDINGS", "off");
  stubCompileProvider({
    extraction: (system) => JSON.stringify({
      concepts: [{ concept: answers.conceptOf(system), summary: "Summary.", is_new: answers.isNew ?? true }],
    }),
    body: (system) => answers.bodies[writingAbout(system)] ?? "",
  });
}
