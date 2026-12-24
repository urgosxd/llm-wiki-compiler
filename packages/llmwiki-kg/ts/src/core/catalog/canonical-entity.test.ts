/**
 * @file packages/llmwiki-kg/ts/src/core/catalog/canonical-entity.test.ts
 * @description The entity-name canonicalization applied at extraction admission (S2, S5b-d).
 *
 * These cases pin the whole rule as a pure function: normalization order, the small es/en map,
 * the prefix strip, the denial cases (nothing over-folds), and idempotence. The admission
 * translation into rows, keys and events is owned by `core/canonical-entity-admission.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { canonicalEntityDisplayName, canonicalEntityName } from "./canonical-entity.js";

describe("canonicalEntityName — the es/en map", () => {
  it("maps every declared surface form to its canonical target", () => {
    const surfaces = ["active", "activation", "activar", "become active", "becomes active", "status active"];
    expect(surfaces.map(canonicalEntityName)).toEqual(surfaces.map(() => "activo"));
  });

  it("passes the already-canonical target through unchanged", () => {
    expect(canonicalEntityName("activo")).toBe("activo");
    expect(canonicalEntityName("ACTIVO")).toBe("activo");
  });
});

describe("canonicalEntityName — normalization order", () => {
  it("trims, lowercases and strips accents before the map lookup", () => {
    expect(canonicalEntityName("  Active  ")).toBe("activo");
    expect(canonicalEntityName("activación")).toBe("activacion");
    expect(canonicalEntityName("  ESTADO Activo ")).toBe("activo");
  });

  it("strips one leading estado or status prefix only when a remainder remains", () => {
    expect(canonicalEntityName("estado Activo")).toBe("activo");
    expect(canonicalEntityName("status Active")).toBe("activo");
    expect(canonicalEntityName("estado Estado Activo")).toBe("estado activo");
  });

  it("trims the remainder after the single prefix strip", () => {
    expect(canonicalEntityName("estado  x")).toBe("x");
    expect(canonicalEntityName("status   Activo")).toBe("activo");
  });

  it("keeps an unaccented unmapped surface in its normalized form", () => {
    expect(canonicalEntityName("Custom Entity")).toBe("custom entity");
    expect(canonicalEntityName("Política de Retención")).toBe("politica de retencion");
  });
});

describe("canonicalEntityName — no over-folding (S5d)", () => {
  it("leaves bare status and bare estado alone", () => {
    expect(canonicalEntityName("status")).toBe("status");
    expect(canonicalEntityName("estado")).toBe("estado");
    expect(canonicalEntityName("  status  ")).toBe("status");
    expect(canonicalEntityName("  estado  ")).toBe("estado");
  });

  it("only strips the exact prefix with a trailing space and a non-empty remainder", () => {
    expect(canonicalEntityName("statuses")).toBe("statuses");
    expect(canonicalEntityName("estados")).toBe("estados");
    expect(canonicalEntityName("estado ")).toBe("estado");
  });
});

describe("canonicalEntityDisplayName — D2 display-name rule", () => {
  it("keeps the incoming spelling when canonicalization changes only case", () => {
    expect(canonicalEntityDisplayName("Alpha")).toBe("Alpha");
    expect(canonicalEntityDisplayName("  Alpha  ")).toBe("Alpha");
    expect(canonicalEntityDisplayName("Custom Entity")).toBe("Custom Entity");
  });

  it("stores the canonical form when accents, a prefix or the map changed the name", () => {
    expect(canonicalEntityDisplayName("Active")).toBe("activo");
    expect(canonicalEntityDisplayName("estado Activo")).toBe("activo");
    expect(canonicalEntityDisplayName("José")).toBe("jose");
    expect(canonicalEntityDisplayName("activación")).toBe("activacion");
  });

  it("satisfies the invariant canonicalEntityName(display) === canonicalEntityName(surface)", () => {
    for (const surface of ["Alpha", "Active", "José", "estado Activo", "status", "Custom Entity"]) {
      expect(canonicalEntityName(canonicalEntityDisplayName(surface))).toBe(canonicalEntityName(surface));
    }
  });
});

describe("canonicalEntityName — idempotence", () => {
  it("returns the same value when applied twice", () => {
    const surfaces = [
      "estado Activo",
      "Active",
      "activation",
      "activación",
      "activar",
      "become active",
      "becomes active",
      "status active",
      "status",
      "estado",
      "Custom Entity",
    ];
    for (const surface of surfaces) {
      expect(canonicalEntityName(canonicalEntityName(surface))).toBe(canonicalEntityName(surface));
    }
  });
});
