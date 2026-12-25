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
import { CANONICAL_ENTITY_NAMES } from "./default_catalog.js";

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
    expect(canonicalEntityName("activación")).toBe("activo");
    expect(canonicalEntityName("estado Activación")).toBe("activo");
    expect(canonicalEntityName("  ESTADO Activo ")).toBe("activo");
  });

  it("strips leading estado or status prefixes repeatedly while a remainder remains", () => {
    expect(canonicalEntityName("estado Activo")).toBe("activo");
    expect(canonicalEntityName("status Active")).toBe("activo");
    expect(canonicalEntityName("estado Estado Activo")).toBe("activo");
    expect(canonicalEntityName("status Status Report")).toBe("report");
    expect(canonicalEntityName("estado estado activo")).toBe("activo");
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

describe("canonicalEntityDisplayName — D5 display-name rule", () => {
  it("folds accents and case in the key but keeps accents in the stored display", () => {
    expect(canonicalEntityDisplayName("Alpha")).toBe("Alpha");
    expect(canonicalEntityDisplayName("  Alpha  ")).toBe("  Alpha  ");
    expect(canonicalEntityDisplayName("Comité de Cambios")).toBe("Comité de Cambios");
    expect(canonicalEntityDisplayName("Política de Retención")).toBe("Política de Retención");
    expect(canonicalEntityDisplayName("José")).toBe("José");
    expect(canonicalEntityDisplayName("activación")).toBe("activo");
    expect(canonicalEntityDisplayName("Custom Entity")).toBe("Custom Entity");
  });

  it("stores the canonical display only when a prefix strip or map hit rewrote the name", () => {
    expect(canonicalEntityDisplayName("Active")).toBe("activo");
    expect(canonicalEntityDisplayName("estado Activo")).toBe("activo");
    expect(canonicalEntityDisplayName("status Status Report")).toBe("report");
    expect(canonicalEntityDisplayName("activation")).toBe("activo");
    expect(canonicalEntityDisplayName("Signature")).toBe("firma");
  });

  it("satisfies the invariant canonicalEntityName(display) === canonicalEntityName(surface)", () => {
    const surfaces = ["Alpha", "Active", "José", "Comité de Cambios", "estado Activo", "status", "Custom Entity"];
    for (const surface of surfaces) {
      expect(canonicalEntityName(canonicalEntityDisplayName(surface))).toBe(canonicalEntityName(surface));
    }
  });
});

describe("canonicalEntityName — bilingual and plural vocabulary (S1, S4b-d)", () => {
  it("folds the new activo surfaces into activo (S4b)", () => {
    const surfaces = [
      "Activo",
      "activate",
      "activates",
      "activación",
      "activations",
      "activaciones",
      "estado Activación",
    ];
    expect(surfaces.map(canonicalEntityName)).toEqual(surfaces.map(() => "activo"));
  });

  it("folds the bilingual pair into firma while firma passes through (S4c)", () => {
    const surfaces = ["firma", "Firma", "firmas", "Firmas", "signature", "signatures", "signing"];
    expect(surfaces.map(canonicalEntityName)).toEqual(surfaces.map(() => "firma"));
  });

  it("leaves the deliberately rejected surfaces unmapped (S4d)", () => {
    expect(canonicalEntityName("sign")).toBe("sign");
    expect(canonicalEntityName("actives")).toBe("actives");
    expect(canonicalEntityName("activars")).toBe("activars");
  });
});

describe("canonicalEntityName — idempotence", () => {
  it("S4e idempotence for every new surface", () => {
    const surfaces = [
      "activate",
      "activates",
      "activación",
      "activations",
      "activaciones",
      "estado Activación",
      "signature",
      "signatures",
      "signing",
      "firmas",
      "Firmas",
      "firma",
      "Firma",
    ];
    for (const surface of surfaces) {
      expect(canonicalEntityName(canonicalEntityName(surface)), surface).toBe(canonicalEntityName(surface));
    }
  });
});

describe("canonicalEntityName — idempotence of the pre-existing vocabulary", () => {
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

  it("S2 idempotence for doubled prefix", () => {
    const surfaces = ["estado Estado Activo", "status Status Report", "estado estado activo"];
    for (const surface of surfaces) {
      expect(canonicalEntityName(canonicalEntityName(surface)), surface).toBe(canonicalEntityName(surface));
    }
  });
});

it("pins the map's exact keys and targets, and the surfaces it must not map (S1, S4d)", () => {
  expect(Object.keys(CANONICAL_ENTITY_NAMES)).toEqual([
    "active",
    "activation",
    "activar",
    "become active",
    "becomes active",
    "status active",
    "activate",
    "activates",
    "activacion",
    "activaciones",
    "activations",
    "signature",
    "signatures",
    "signing",
    "firmas",
  ]);
  const targets = Object.values(CANONICAL_ENTITY_NAMES);
  expect(targets.every((target) => target === "activo" || target === "firma")).toBe(true);
  expect(Object.hasOwn(CANONICAL_ENTITY_NAMES, "firma")).toBe(false);
  for (const surface of ["sign", "actives", "activars"]) {
    expect(canonicalEntityName(surface), surface).toBe(surface);
  }
  expect(canonicalEntityName("estado estado Activación")).toBe("activo");
});
