/**
 * @file packages/api/src/parity/flow-surface-http-direction.test.ts
 * @description S2's REVERSE direction: every route the graph app really answers is declared.
 *
 * ## The hole this file closes
 *
 * `flow-surface-parity.test.ts` walks the DECLARATIONS and asks whether each one exists. That is
 * one of S2's two directions, and on its own it is blind to a route nobody declared. Measured, not
 * supposed: deleting `POST /stacks/:stackId/classification-log/prune` from its router left that
 * suite 11/11 green, because nothing enumerated what the app really answers.
 *
 * So this file walks the other way. `createApp()` is enumerable — mounted routers included — so its
 * whole route table is read and every route in it must be accounted for in exactly one of two ways:
 *
 * | accounting | where it lives |
 * | --- | --- |
 * | a flow operation's HTTP route | `KG_FLOW_SURFACE.ops[].http.routes` |
 * | an out-of-flow route group, with a reason | `KG_FLOW_SURFACE.outOfFlowRoutes` |
 *
 * A route that is neither is a failure that names it, and a route both would claim is a failure too
 * — that is what "exactly one" means here.
 *
 * ## Why the wiki dimension is not enumerated, said instead of skipped
 *
 * The wiki's HTTP surface has no inventory to read: the viewer's path lists are module-private
 * (packages/wiki/src/viewer/server.ts:309 `SNAPSHOT_ONLY_HANDLERS`, :323 `REGISTERED_EXACT_PATHS`,
 * :342 `REGISTERED_PATH_PREFIXES`) and packages/api/src/host/api.ts:873 dispatches imperatively — one
 * ordered list of `if` branches, not a table. A wiki route can therefore be proved PRESENT by
 * answering it, which the sibling suite does, but the population cannot be enumerated, so no reverse
 * assertion is claimed for this dimension. The last test here pins that limit, and it fails the day
 * an inventory is exported — which is when the reverse direction becomes possible and owed.
 *
 * ## Why this is a second file rather than part of the parity suite
 *
 * The house size rule (eslint.config.mjs:277, `max-lines` 399 code lines) refuses one file holding
 * both directions. The split is by DIRECTION, so each file's failure names its own half.
 *
 * ## Why the mount paths are captured rather than read
 *
 * `router@2` compiles a mount path into a matcher at construction and sets `layer.path` only when
 * the layer MATCHES a request (node_modules/router/lib/layer.js:44-96, `Layer.prototype.match`). A
 * freshly built app therefore has `path === undefined` on every mount, and a walk that trusted it
 * would report `/stacks/:stackId/lint` as `/:stackId/lint` and `/aks/v1/entities` as `/entities` —
 * a wrong table that looks plausible. {@link recordedMountPaths} takes the path from the call that
 * DECLARES the mount instead; it is the only place in this suite that reaches into Express.
 */
import { describe, expect, it } from "vitest";
import { Router } from "express";
import { createApp } from "@repo/kg/server";
import * as wikiViewer from "@repo/wiki/viewer-server";
import { resolveMethod } from "../../../llmwiki-kg/ts/src/http-contract.js";
import { KG_FLOW_SURFACE } from "../../../llmwiki-kg/ts/src/mcp/flow-surface.js";
import * as wikiHostApi from "../host/api.js";

/** One route, as a declaration spells it or as the app really answers it. */
interface RouteLike {
  readonly method: string;
  readonly path: string;
}

/** An Express layer: a route, a mounted router, or plain middleware. */
type Layer = ReturnType<typeof createApp>["router"]["stack"][number];

/** The citation an out-of-flow reason has to carry, as the sibling suite requires of an exclusion. */
const CODE_CITATION = /\.ts\b/;

/** A reason that restates the future instead of naming a cause, which S2 refuses by name. */
const FUTURE_REASON = /not yet|to be added|will be added|\bTODO\b|\btask\s*T\d/i;

/** A value that satisfies every `:param` segment without being a real id. */
const PROBE = "00000000-0000-4000-8000-000000000000";

/** Fold `:param` names away and drop the trailing slash, so declared and live patterns compare. */
function canonicalPath(pattern: string): string {
  const folded = pattern
    .split("/")
    .map((segment) => (segment.startsWith(":") ? ":" : segment))
    .join("/");
  return folded.length > 1 ? folded.replace(/\/$/, "") : folded;
}

/** A declared pattern with every `:param` segment filled, for Express's own matcher. */
function concretePath(pattern: string): string {
  return pattern.replace(/:[^/]+/g, PROBE);
}

/** A mount's `/` folded away, then the layer's own path: Express's mount arithmetic. */
function joinLivePath(prefix: string, suffix: string): string {
  return `${prefix === "/" ? "" : prefix}${suffix === "/" ? "" : suffix}`;
}

/** The layers of the router mounted in `layer`, or undefined for a route or plain middleware. */
function mountedLayers(layer: Layer): readonly Layer[] | undefined {
  const candidate: unknown = Reflect.get(layer.handle, "stack");
  return Array.isArray(candidate) ? (candidate as readonly Layer[]) : undefined;
}

/**
 * Records the path every `Router#use` was given, for the duration of one app construction.
 *
 * See the file header for why the path cannot be read back off the layer. `build` constructs the
 * app inside the window, and the original method is restored in `finally` so a throw cannot leave a
 * patched library behind.
 *
 * @param build - Constructs the app whose mounts are being recorded.
 * @returns Each mounted router function, mapped to the path it was mounted at.
 */
function recordedMountPaths(build: () => void): Map<unknown, string> {
  const mounts = new Map<unknown, string>();
  const proto = Router.prototype as unknown as { use: (...args: unknown[]) => unknown };
  const original = proto.use;
  proto.use = function captureUse(this: unknown, ...args: unknown[]): unknown {
    const mountPath = typeof args[0] === "string" ? args[0] : "/";
    for (const candidate of args) {
      if (typeof candidate === "function") mounts.set(candidate, mountPath);
    }
    return original.apply(this, args);
  };
  try {
    build();
  } finally {
    proto.use = original;
  }
  return mounts;
}

/** Descend `stack` the way Express dispatches, prefixing each route with the mounts above it. */
function collectLiveRoutes(
  stack: readonly Layer[],
  prefix: string,
  found: Map<string, RouteLike>,
  mounts: Map<unknown, string>,
): void {
  for (const layer of stack) {
    if (layer.route !== undefined) {
      const live = joinLivePath(prefix, layer.route.path);
      for (const handler of layer.route.stack) {
        const method: unknown = handler.method;
        if (typeof method !== "string") continue;
        const route = { method: method.toUpperCase(), path: live };
        found.set(`${route.method} ${canonicalPath(live)}`, route);
      }
      continue;
    }
    const mounted = mountedLayers(layer);
    if (mounted !== undefined) {
      const mountPath = mounts.get(layer.handle) ?? "";
      collectLiveRoutes(mounted, joinLivePath(prefix, mountPath), found, mounts);
    }
  }
}

/** The graph app's whole real route table, deduplicated, in declaration order. */
function liveGraphRoutes(): RouteLike[] {
  const found = new Map<string, RouteLike>();
  let stack: readonly Layer[] = [];
  const mounts = recordedMountPaths(() => {
    stack = createApp().router.stack;
  });
  collectLiveRoutes(stack, "", found, mounts);
  return [...found.values()];
}

/** Every route the register accounts for, keyed by verb and canonical pattern, with its claimant. */
function routeAccounting(): Map<string, string[]> {
  const claimed = new Map<string, string[]>();
  const claim = (route: RouteLike, by: string): void => {
    const key = `${route.method} ${canonicalPath(route.path)}`;
    claimed.set(key, [...(claimed.get(key) ?? []), by]);
  };
  for (const op of KG_FLOW_SURFACE.ops) {
    if (op.http.kind !== "present") continue;
    for (const route of op.http.routes ?? []) claim(route, `kg:${op.id}[tier=${op.tier}]`);
  }
  for (const group of KG_FLOW_SURFACE.outOfFlowRoutes) {
    const named = group.routes.map((route) => `${route.method} ${route.path}`).join(" + ");
    for (const route of group.routes) claim(route, `out-of-flow:${named}`);
  }
  return claimed;
}

/** A live graph route nobody declared, or one two declarations both claim. */
function undeclaredRouteProblems(): string[] {
  const claimed = routeAccounting();
  const problems: string[] = [];
  for (const live of liveGraphRoutes()) {
    const by = claimed.get(`${live.method} ${canonicalPath(live.path)}`) ?? [];
    if (by.length === 0) {
      problems.push(
        `kg:route ${live.method} ${live.path} is neither a flow operation's route nor declared out of flow`,
      );
    }
    if (by.length > 1) {
      problems.push(`kg:route ${live.method} ${live.path} is claimed twice (${by.join(", ")})`);
    }
  }
  return problems;
}

/** An out-of-flow route the real stack does not answer, or a group whose reason checks nothing. */
function outOfFlowRouteProblems(): string[] {
  const stack = createApp().router.stack;
  const problems: string[] = [];
  for (const group of KG_FLOW_SURFACE.outOfFlowRoutes) {
    const first = group.routes[0] ?? { method: "?", path: "?" };
    const where = `kg:out-of-flow ${first.method} ${first.path}`;
    const reasonFails =
      group.reason.trim().length < 40 ||
      !CODE_CITATION.test(group.reason) ||
      FUTURE_REASON.test(group.reason);
    if (reasonFails) problems.push(`${where}: reason is not a citation a reader can check`);
    for (const route of group.routes) {
      if (resolveMethod(stack, concretePath(route.path), route.method).kind !== "full") {
        problems.push(`${where}: ${route.method} ${route.path} is declared and no route answers it`);
      }
    }
  }
  return problems;
}

/** The exported values that could be a route inventory: every array, Map and Set a module exports. */
function exportedInventories(namespace: object): string[] {
  return Object.entries(namespace)
    .filter(([, value]) => Array.isArray(value) || value instanceof Map || value instanceof Set)
    .map(([name]) => name);
}

describe("every route the graph app really answers is declared", () => {
  it("accounts for each live route as a flow route or an out-of-flow route", () => {
    expect(undeclaredRouteProblems()).toEqual([]);
  });

  it("backs every out-of-flow route with a reason and a route that answers", () => {
    expect(outOfFlowRouteProblems()).toEqual([]);
  });
});

describe("the wiki reverse direction is a declared limit, not a silent omission", () => {
  it("has no route inventory to enumerate, so only a request can prove a wiki route", () => {
    // The population is proved per DECLARATION, and a reverse direction needs a route table. The
    // wiki dimension has none to read: the viewer's path lists are module-private
    // (packages/wiki/src/viewer/server.ts:309, :323, :342) and the mutation mount is dispatched
    // imperatively (packages/api/src/host/api.ts:873). Exporting either inventory fails this test,
    // which is how the limit stays visible instead of becoming a gap nobody can see.
    expect(exportedInventories(wikiHostApi)).toEqual([]);
    expect(exportedInventories(wikiViewer)).toEqual([]);
    expect(typeof wikiHostApi.handleApiRequest).toBe("function");
  });
});
