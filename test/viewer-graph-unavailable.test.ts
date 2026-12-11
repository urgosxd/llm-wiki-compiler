import "./fixtures/file-mode.js";
import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildViewerSnapshot } from "../packages/wiki/src/viewer/snapshot.js";

describe("S2/S15 — a Stack-less snapshot has no graph, and keeps the page payload", () => {
  it("reports the graph unavailable while the page payload keeps the body links", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "graph-unavailable-"));
    await mkdir(path.join(root, "wiki/concepts"), { recursive: true });
    await writeFile(path.join(root, "wiki/concepts/alpha.md"), "---\ntitle: Alpha\n---\nSee [[Beta]].\n", "utf8");
    await writeFile(path.join(root, "wiki/concepts/beta.md"), "---\ntitle: Beta\n---\nBody.\n", "utf8");
    const snap = await buildViewerSnapshot(root, {} as NodeJS.ProcessEnv);
    expect(snap.graph).toEqual({ available: false, nodes: [], edges: [] });
    expect(snap.pages.find((p) => p.id === "concepts/alpha")?.outgoingLinks).toEqual(["concepts/beta"]);
  });
});
