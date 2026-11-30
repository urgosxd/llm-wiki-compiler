/**
 * @file test/artifact/quiet-scope-detector.test.ts
 * @description The quiet-scope detector can SEE, and can still FAIL, on synthetic bundle text shaped
 * the way esbuild emits it. These fixtures are the reason a `0` from
 * `countQuietScopeConstructions` may be read as evidence at all.
 *
 * The shapes below are copied from a real `dist/index.js` (lines 60 and 72): a hoisted declarator
 * list that names `quietScope` without an initializer, then the construction at a second site. A
 * declarator-keyed probe fails fixture 1 and fixture 2 — both would read `0` — which is precisely the
 * dead-probe defect these tests exist to prevent from coming back.
 */

import { describe, expect, it } from "vitest";
import { countQuietScopeConstructions, QUIET_SCOPE_CONSTRUCTION_PATTERN, quietScopeConstructionPositions } from "./quiet-scope-detector.js";

/** The emitted shape: hoisted names, then one construction at a second site. */
const HOISTED = "var a, quietScope, b;\nfunction f() {\n  quietScope = new AsyncLocalStorage();\n}\n";

/** The same bundle with a second copy of the output module, so two sites construct it. */
const DUPLICATE =
  "var a, quietScope, b;\nquietScope = new AsyncLocalStorage();\nf = () => {\n  quietScope = new AsyncLocalStorage();\n};\n";

describe("the quiet-scope detector", () => {
  it("counts the hoisted shape esbuild emits", () => {
    expect(countQuietScopeConstructions(HOISTED), "the emitted hoisted shape must be seen").toBe(1);
  });

  it("counts a second construction and reports both sites", () => {
    const positions = quietScopeConstructionPositions(DUPLICATE);
    expect(countQuietScopeConstructions(DUPLICATE), "a second copy must raise the count").toBe(2);
    expect(new Set(positions).size, "the two constructions must sit at distinct offsets").toBe(2);
  });

  it("ignores a scope stored on a member instead of the module binding", () => {
    expect(countQuietScopeConstructions("obj.quietScope = new AsyncLocalStorage();\n")).toBe(0);
  });

  it("ignores the sibling verbose scope's construction", () => {
    expect(countQuietScopeConstructions("var a, verboseScope, b;\nverboseScope = new AsyncLocalStorage();\n")).toBe(0);
  });

  it("ignores a longer binding name ending in the scope's name", () => {
    expect(countQuietScopeConstructions("var myquietScope;\nmyquietScope = new AsyncLocalStorage();\n")).toBe(0);
  });

  it("ignores an equality comparison", () => {
    expect(countQuietScopeConstructions("if (quietScope == new AsyncLocalStorage()) {}\n")).toBe(0);
  });

  it("accepts the single-statement form a hand-written fixture uses", () => {
    expect(countQuietScopeConstructions("var quietScope = new AsyncLocalStorage();\n")).toBe(1);
  });

  it("does not key on the declarator list esbuild emits", () => {
    // The dead probe's key. It matches neither the hoisted list nor a build output, so it can only
    // ever report zero; this assertion is the guard that keeps a future edit from restoring it.
    const pattern = new RegExp(QUIET_SCOPE_CONSTRUCTION_PATTERN, "g");
    expect("var a, quietScope, b;".match(pattern), "a hoisted declarator list is not a construction").toBeNull();
    expect("quietScope = new AsyncLocalStorage();".match(pattern), "the construction is the key").toHaveLength(1);
  });
});
