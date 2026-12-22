/**
 * @file test/compiler/wiki-compile-retired-material.test.ts
 * @description `S6` of `odd/tasks/source-update-reconciliation.md`: the wiki compile's
 * generation prompt carries no retired graph material, and a replaced source rewrites the
 * page body from the NEW text.
 *
 * ## Why this is a CHARACTERIZATION guard and not a RED->GREEN fix
 *
 * The measurement that produced this file found nothing to fix: the prompt assemblers in
 * `packages/wiki/src/compiler/prompts.ts` take strings only — the concept title, the
 * combined source material, the existing page and the sibling pages — and the compile
 * pipeline reads no `ontology_*` row and imports no `@repo/kg` module at all. `POST
 * /api/compile` composes the `wiki` dimension alone (`compileReportOf` reports `kg` as
 * `not-in-route`, pinned in `packages/api/src/host/compile-report.test.ts`). So there is no
 * code path a retired edge or entity could travel through, and a failing-before test cannot
 * exist for an invariant that already holds.
 *
 * What a guard CAN pin is the seam itself, at two levels:
 *
 *   1. BEHAVIOURAL, through the public interface: the generation prompt a real compile hands
 *      the model equals `buildPagePrompt` of its documented inputs, byte for byte. Any
 *      extra material — a graph row included — would break that equality.
 *   2. STRUCTURAL, because the absence of a read has no runtime observable: no module under
 *      `packages/wiki/src/compiler/` names an ontology table or the KG package, and the
 *      compile's corpus is `wiki.source_documents`, never the graph's `stack_documents`.
 *
 * The replaced-source half is purely behavioural: the same source identity is re-staged
 * with new bytes, the second run's SOURCE MATERIAL section holds the new text and not the
 * old precondition, and the written page body is the model's answer to that new material.
 *
 * Only the LLM boundary is stubbed (the shared provider spies). Change detection, the
 * extraction cache, the prompt builders, the renderer and the page write stay production.
 */
import { describe, expect, it } from "vitest";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { useCompileProject } from "../fixtures/compile-project.js";
import { mockReconciliationProvider } from "../fixtures/reconciliation-project.js";
import { compileAndReport } from "../../packages/wiki/src/compiler/index.js";
import { buildPagePrompt } from "../../packages/wiki/src/compiler/prompts.js";
import { numberLines } from "../../packages/wiki/src/compiler/prompt-budget.js";

/** The concept the stubbed extractor reports for every source text. */
const CONCEPT = "Gateway";

/** The precondition the OLD source states: the fact a replacement retires. */
const OLD_PRECONDITION = "The gateway requires a live certificate before it opens.";

/** The first version of the source. */
const OLD_SOURCE = `---\ntitle: Gateway\n---\n\n# Gateway\n\n${OLD_PRECONDITION}\n`;

/** The fact the REPLACED source states instead. */
const NEW_FACT = "The gateway signs every request with a rotating key.";

/** The replacement bytes, staged under the SAME identity (filename). */
const NEW_SOURCE = `---\ntitle: Gateway\n---\n\n# Gateway\n\n${NEW_FACT}\n`;

/** The page body the model writes from the old material. */
const OLD_BODY = `${OLD_PRECONDITION} ^[gateway.md]`;

/** The page body the model writes from the replaced material. */
const NEW_BODY = `${NEW_FACT} ^[gateway.md]`;

const ctx = useCompileProject({
  dirSuffix: "retired-material",
  sourceFile: "gateway.md",
  sourceContent: OLD_SOURCE,
});

/** Sources root, resolved from this file so the pin never depends on the runner's cwd. */
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The compile modules whose prompt path must hold no graph read. */
const COMPILER_DIR = path.join(REPO, "packages", "wiki", "src", "compiler");

/** The wiki dimension's source-document store: the compile's ONLY corpus. */
const SOURCE_STORE = path.join(
  REPO, "packages", "wiki", "src", "dimensions", "wiki", "source-documents-store.ts",
);

/** The page the compile writes for {@link CONCEPT}. */
function pageFile(): string {
  return path.join(ctx.dir, "wiki", "concepts", "gateway.md");
}

/** The combined-content block one source contributes to the page prompt. */
function materialFor(file: string, content: string): string {
  return `--- SOURCE: ${file} ---\n\n${numberLines(content)}`;
}

/** The SOURCE MATERIAL section of a page-generation prompt, delimiters excluded. */
function sourceMaterialOf(prompt: string): string {
  const start = prompt.indexOf("--- SOURCE MATERIAL ---");
  const end = prompt.indexOf("--- END SOURCE MATERIAL ---");
  return start === -1 || end === -1 ? "" : prompt.slice(start, end);
}

/** Every prompt the page-generation call received, in arrival order. */
function generationPrompts(prompts: readonly string[]): string[] {
  return prompts.filter((prompt) => prompt.includes("Concept to write about:"));
}

/** Fresh temporary project + a gateway source: the shared fixture owns creation/removal. */
interface GatewayProvider {
  readonly prompts: string[];
  setBody(body: string): void;
}

/**
 * Stub the model boundary and record every page-generation prompt it was handed.
 *
 * The extraction answers {@link CONCEPT} for any text; the completion records the system
 * prompt and answers the body the case set, so a run's prompt and its written page body can
 * be observed together without a vendor call.
 *
 * @returns The captured prompts and the setter for the completion answer.
 */
function stubGatewayProvider(): GatewayProvider {
  const provider = mockReconciliationProvider();
  const prompts: string[] = [];
  let body = "";
  provider.toolCall.mockImplementation(async (_system, _messages, tools) => {
    if (tools[0]?.name === "judge_reference") return "";
    if (tools[0]?.name === "assign_categories") return "";
    return JSON.stringify({
      concepts: [{ concept: CONCEPT, summary: "Summary.", is_new: true }],
    });
  });
  provider.complete.mockImplementation(async (system: string) => {
    prompts.push(system);
    return body;
  });
  return { prompts, setBody: (next: string) => { body = next; } };
}

describe("the wiki compile generation prompt carries no retired graph material", () => {
  it("equals the documented builder's output for its source material alone", async () => {
    const provider = stubGatewayProvider();
    provider.setBody(OLD_BODY);

    await compileAndReport(ctx.dir);

    const generation = generationPrompts(provider.prompts);
    expect(generation).toHaveLength(1);
    // Byte equality: the prompt IS the builder's text for the one source it compiled. A
    // retired relationship or entity would have to arrive as extra material, and there is
    // nowhere in this string for it to be.
    expect(generation[0]).toBe(
      buildPagePrompt(CONCEPT, materialFor("gateway.md", OLD_SOURCE), "", ""),
    );
  });

  it("reads no ontology row and no KG package on the prompt path", async () => {
    const files = (await readdir(COMPILER_DIR)).filter(
      (file) => file.endsWith(".ts") && !file.endsWith(".test.ts"),
    );
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = await readFile(path.join(COMPILER_DIR, file), "utf-8");
      expect(source, file).not.toMatch(/ontology_(entities|relationships)/);
      expect(source, file).not.toMatch(/@repo\/kg/);
      expect(source, file).not.toMatch(/\bretired_at\b/);
    }
  });

  it("takes its source text from the wiki's own document rows, not stack_documents", async () => {
    const store = await readFile(SOURCE_STORE, "utf-8");

    expect(store).toMatch(/from wiki\.source_documents/);
    expect(store).not.toMatch(/(from|join)\s+stack_documents\b/i);
  });
});

describe("a replaced source rewrites the page body from the new text", () => {
  it("feeds the new material and retires the old precondition from the prompt", async () => {
    const provider = stubGatewayProvider();
    provider.setBody(OLD_BODY);
    await compileAndReport(ctx.dir);
    expect(await readFile(pageFile(), "utf-8")).toContain(OLD_PRECONDITION);

    provider.setBody(NEW_BODY);
    await writeFile(path.join(ctx.dir, "sources", "gateway.md"), NEW_SOURCE, "utf-8");
    const prompts: string[] = [];
    provider.prompts.length = 0;
    await compileAndReport(ctx.dir);
    prompts.push(...generationPrompts(provider.prompts));

    expect(prompts).toHaveLength(1);
    const material = sourceMaterialOf(prompts[0]);
    expect(material).toContain(NEW_FACT);
    expect(material).not.toContain(OLD_PRECONDITION);
  });

  it("writes the model's new answer as the page body", async () => {
    const provider = stubGatewayProvider();
    provider.setBody(OLD_BODY);
    await compileAndReport(ctx.dir);

    provider.setBody(NEW_BODY);
    await writeFile(path.join(ctx.dir, "sources", "gateway.md"), NEW_SOURCE, "utf-8");
    await compileAndReport(ctx.dir);

    const page = await readFile(pageFile(), "utf-8");
    expect(page).toContain(NEW_BODY);
    expect(page).not.toContain(OLD_PRECONDITION);
  });
});
