/**
 * @file packages/api/src/parity/openapi-ingest/route-coverage.test.ts
 * @description S1's enumeration: the document must name exactly the operations the host
 * dispatcher really claims, and each of them must answer at runtime.
 *
 * THE FAILURE THIS CLOSES. A route can appear in the code and in no document, which is how a
 * recent enumeration of this surface found 26 routes that no report had listed. A test that
 * only checks "every documented path exists" cannot see that failure: it walks the document
 * and asks about each entry, so an operation nobody wrote down is invisible. This file asserts
 * SET EQUALITY in both directions over an extraction of the dispatcher's own text.
 *
 * WHY THE HOST SURFACE ONLY. The KG Express sub-app is a second surface on the same listener;
 * its routes are enumerable through Express's own matcher and are pinned by
 * `packages/api/src/parity/flow-surface-http-direction.test.ts`, which is the file this one
 * deliberately does not duplicate. What this file proves about them is narrower and honest: a
 * documented path outside `/api` must sit under a declared `mount` exclusion, so a stray path
 * cannot be smuggled in by writing it as prose.
 *
 * WHY EVERY CHECK COLLECTS. One run reports every offender with its pointer or its
 * `METHOD template`, so a drift list is read once rather than discovered one failure per run.
 *
 * Unit tier: file reads and in-process dispatcher calls. No listener, no database, no clock.
 */
import { describe, expect, it } from "vitest";
import { documentLabel, loadDocument, operationsOf } from "./document.js";
import { extractHostOperations, isForbidden, isMountedElsewhere, normaliseTemplate, scopeExclusions, VIEWER_METHOD_RULE } from "./host-routes.js";
import { claimsViaApiMount, claimsViaViewerMount, concretePath } from "./probe.js";
import { lineAt } from "./source-text.js";

/** One documented operation as `METHOD template`, normalised. */
function documentedEntry(method: string, template: string): string {
  return `${method} ${normaliseTemplate(template)}`;
}

/** Every documented operation, normalised and sorted. */
function documentedOperations(): readonly string[] {
  return operationsOf(loadDocument())
    .map((operation) => documentedEntry(operation.method, operation.template))
    .sort();
}

/** The documented operations the host `/api` mount serves. */
function documentedHostOperations(): readonly string[] {
  return documentedOperations().filter((entry) => (entry.split(" ")[1] ?? "").startsWith("/api/"));
}

/** True when the viewer's own dispatch would route this (method, path) to the jobs handler. */
function viewerClaims(method: string, path: string): boolean {
  return method === "GET" && claimsViaViewerMount(path);
}

/** The mounts that claim one operation, by name, for a message that says who answered. */
async function ownersOf(method: string, path: string): Promise<readonly string[]> {
  const owners: string[] = [];
  if (await claimsViaApiMount(method, path)) owners.push("api");
  if (viewerClaims(method, path)) owners.push("viewer");
  return owners;
}

describe("the documented host surface is the live host surface", () => {
  it("documents exactly the operations the dispatcher claims, in both directions", () => {
    const extracted = extractHostOperations().map((operation) => `${operation.method} ${operation.template}`);
    expect(documentedHostOperations(), `${documentLabel()} vs the dispatch source`).toEqual(extracted);
  });

  it("names each documented operation to exactly one real mount at runtime", async () => {
    const problems: string[] = [];
    for (const entry of documentedHostOperations()) {
      const [method, template] = entry.split(" ");
      const owners = await ownersOf(method ?? "", concretePath(template ?? ""));
      if (owners.length !== 1) problems.push(`${entry} is claimed by [${owners.join(", ") || "no mount"}]`);
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("extracts nothing the dispatcher does not answer", async () => {
    const problems: string[] = [];
    for (const operation of extractHostOperations()) {
      const owners = await ownersOf(operation.method, concretePath(operation.template));
      if (owners.length === 0) problems.push(`${operation.method} ${operation.template} is extracted but nothing answers it`);
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("collapses to nothing rather than to a smaller population it cannot report", () => {
    const extracted = extractHostOperations();
    expect(extracted.length, "the extraction found no operations at all").toBeGreaterThanOrEqual(9);
    expect(extracted.filter((operation) => !/^\/api\/[A-Za-z0-9/_{}-]*$/.test(operation.template))).toEqual([]);
  });
});

describe("scope exclusions keep the contract honest about what it leaves out", () => {
  it("documents no forbidden path, and nothing outside a mounted surface", () => {
    const templates = documentedOperations().map((entry) => entry.split(" ")[1] ?? "");
    expect(templates.filter((template) => isForbidden(template)), "a transport is documented as if it were REST").toEqual([]);
    const outside = templates.filter((template) => !template.startsWith("/api/") && !isMountedElsewhere(template));
    expect(outside, "documented paths outside /api and outside every declared mount").toEqual([]);
  });

  it("gives every exclusion a reason a reviewer could falsify", () => {
    const problems = scopeExclusions().flatMap((exclusion) =>
      exclusion.reason.length > 30 && exclusion.path.startsWith("/") ? [] : [`${exclusion.path} has no usable reason`],
    );
    expect(problems, problems.join("\n")).toEqual([]);
  });

  it("cites the viewer rule that keeps its two reads GET-only", () => {
    expect(lineAt(VIEWER_METHOD_RULE.source, VIEWER_METHOD_RULE.line) ?? "").toContain(VIEWER_METHOD_RULE.anchor);
  });
});
