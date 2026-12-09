/**
 * @file packages/foundation/test/graph-events/store-surface.test.ts
 * @description The append-only surface, pinned by TYPE so a later widening is a compile error.
 *
 * ## What this file does, and what it deliberately does not
 *
 * `EventStore` is the contract and `createEventStore` is the one implementation, so both halves are
 * pinned here: the interface cannot gain a fourth operation, and the VALUE a caller actually holds
 * cannot either -- not in the type and not among its runtime keys. What spec S2/S5 ask for is the
 * absence of a capability: no update path and no delete path anywhere in the contract, because an
 * UPDATE makes the log disagree with the projection it produced and a DELETE erases the only record
 * that a fact was ever stated. Absence is enforced by the DECLARATION, so the check has to be a type
 * assertion, and `expectTypeOf` fails the type-check the moment `update`, `delete`, `remove`,
 * `replace` or any other writer joins the surface.
 *
 * Its precision is stated rather than implied: `pnpm exec tsc --noEmit` excludes `*.test.ts` and
 * `tsconfig.test.json` does not include this package, so today these assertions are documentation a
 * reader gets for free and a gate does not run. The real enforcement is that the interface names
 * three operations and a consumer cannot call a fourth; the runtime key check below is the half that
 * fails in a gate, because vitest does execute it.
 */
import { describe, expect, expectTypeOf, it } from "vitest";

import type { DatabaseHandle } from "@repo/foundation";
import {
  createEventStore,
  type EventStore,
  type StoredEvent,
} from "@repo/foundation/graph-events";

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

describe("createEventStore", () => {
  it("returns the pinned surface, so the implementation cannot widen it", () => {
    expectTypeOf<ReturnType<typeof createEventStore>>().toEqualTypeOf<EventStore>();
    expectTypeOf<ReturnType<typeof createEventStore>>().not.toHaveProperty("update");
    expectTypeOf<ReturnType<typeof createEventStore>>().not.toHaveProperty("delete");
  });

  it("carries exactly three reachable members at runtime, so no write path hides behind a name", () => {
    const store = createEventStore({} as DatabaseHandle);

    expect(Object.keys(store).sort()).toEqual(["append", "readFrom", "readStream"]);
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
