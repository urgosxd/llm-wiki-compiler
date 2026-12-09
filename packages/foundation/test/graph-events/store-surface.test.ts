/**
 * @file packages/foundation/test/graph-events/store-surface.test.ts
 * @description The append-only surface, pinned by TYPE so a later widening is a compile error.
 *
 * ## What this file does, and what it deliberately does not
 *
 * `EventStore` is declarations only -- T3 implements it -- so there is no behaviour to exercise
 * here. What spec S2/S5 ask for is the absence of a capability: no update path and no delete path
 * anywhere in the contract, because an UPDATE makes the log disagree with the projection it
 * produced and a DELETE erases the only record that a fact was ever stated. Absence is enforced by
 * the DECLARATION, so the check has to be a type assertion, and `expectTypeOf` is one: it fails the
 * type-check the moment `update`, `delete`, `remove`, `replace` or any other writer joins the
 * interface.
 *
 * Its precision is stated rather than implied: `pnpm exec tsc --noEmit` excludes `*.test.ts` and
 * `tsconfig.test.json` does not include this package, so today these assertions are documentation
 * a reader gets for free and a gate does not run. The real enforcement is that the interface names
 * three operations and a consumer cannot call a fourth.
 */
import { describe, expectTypeOf, it } from "vitest";

import type { EventStore, StoredEvent } from "../../src/graph-events/index.js";

describe("EventStore", () => {
  it("declares exactly the three append-only operations", () => {
    expectTypeOf<keyof EventStore>().toEqualTypeOf<"append" | "readStream" | "readFrom">();
  });

  it("carries no update and no delete operation under any spelling", () => {
    expectTypeOf<EventStore>().not.toHaveProperty("update");
    expectTypeOf<EventStore>().not.toHaveProperty("delete");
    expectTypeOf<EventStore>().not.toHaveProperty("remove");
    expectTypeOf<EventStore>().not.toHaveProperty("replace");
  });
});

describe("StoredEvent", () => {
  it("carries the driver's own type for a bigint seq, which is text", () => {
    expectTypeOf<StoredEvent<unknown>["seq"]>().toEqualTypeOf<string>();
  });

  it("carries the registration order and the two identities the row owns", () => {
    expectTypeOf<StoredEvent<unknown>>().toHaveProperty("stackId");
    expectTypeOf<StoredEvent<unknown>>().toHaveProperty("eventId");
    expectTypeOf<StoredEvent<unknown>>().toHaveProperty("recordedAt");
  });
});
