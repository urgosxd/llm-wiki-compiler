/**
 * @file packages/api/src/host/api-ontology-contract.test.ts
 * @description The `ontology_contract` query parameter of `POST /api/ingest`: what it settles
 * for an absent, explicit, repeated and invalid value (S1, S4a, S4d).
 *
 * ## Why these assertions
 *
 * The parameter is one small function and every wrong version of it answers something
 * plausible: a GET-style read (`.get`) takes the FIRST occurrence where the knowledge-graph
 * route takes the last, an invalid value that falls back to the default is the
 * accepted-and-ignored defect S1 forbids, and an absent value that answers `undefined` leaves
 * the caller unable to publish an EFFECTIVE contract.
 *
 * The 422 body is asserted as a LITERAL, not as whatever the mapper returns today: it is
 * KG's own `literal_error` shape (`errors-strings.test.ts:124-126`) and the point of reusing
 * KG's validator is that the host cannot drift from it. When the mapper's wording changes,
 * this pin fails and the divergence is deliberate.
 */
import type { IncomingMessage, ServerResponse } from "http";
import { describe, expect, it } from "vitest";
import type { IngestOntologyContract } from "@repo/wiki/job-types";
import { settleOntologyContract } from "./api-ontology-contract.js";

/** The exact 422 body KG answers for a value outside the enum. */
const LITERAL_ERROR = {
  detail: [
    {
      type: "literal_error",
      loc: ["query", "ontology_contract"],
      msg: "Input should be 'open', 'strict' or 'persist'",
      input: "bogus",
      ctx: { expected: "'open', 'strict' or 'persist'" },
    },
  ],
};

/** What one call settled, and what it wrote on the response. */
interface Settled {
  readonly value: IngestOntologyContract | undefined;
  readonly status: number;
  readonly payload: string;
}

/**
 * Run the query settlement against one request URL and capture the response.
 *
 * @param url - Request URL, including the query string.
 * @returns The effective contract (or `undefined` when refused) plus what was written.
 */
function settle(url: string): Settled {
  let payload = "";
  const res = {
    statusCode: 0,
    setHeader: () => res,
    end: (chunk?: unknown) => {
      payload += typeof chunk === "string" ? chunk : "";
    },
  };
  const value = settleOntologyContract(
    { url } as IncomingMessage,
    res as unknown as ServerResponse,
  );
  return { value, status: res.statusCode, payload };
}

describe("the ontology_contract query parameter", () => {
  it("settles the effective persist for an absent parameter, writing nothing", () => {
    const settled = settle("/api/ingest?stackId=s");

    expect(settled.value).toBe("persist");
    expect(settled.status).toBe(0);
    expect(settled.payload).toBe("");
  });

  it("takes each of the three admitted values as it was written", () => {
    expect(settle("/api/ingest?ontology_contract=open").value).toBe("open");
    expect(settle("/api/ingest?ontology_contract=strict").value).toBe("strict");
    expect(settle("/api/ingest?ontology_contract=persist").value).toBe("persist");
  });

  it("takes the LAST occurrence of a repeated parameter, in either order", () => {
    expect(settle("/api/ingest?ontology_contract=open&ontology_contract=strict").value).toBe("strict");
    expect(settle("/api/ingest?ontology_contract=strict&ontology_contract=open").value).toBe("open");
  });

  it("answers KG's own 422 for a value outside the enum, and settles nothing", () => {
    const settled = settle("/api/ingest?ontology_contract=bogus");

    expect(settled.value).toBeUndefined();
    expect(settled.status).toBe(422);
    expect(JSON.parse(settled.payload)).toEqual(LITERAL_ERROR);
  });

  it("refuses an empty value rather than reading it as absent", () => {
    const settled = settle("/api/ingest?ontology_contract=");

    expect(settled.value).toBeUndefined();
    expect(settled.status).toBe(422);
    const body = JSON.parse(settled.payload) as { detail: { msg: string; input: unknown }[] };
    expect(body.detail[0]?.msg).toBe("Input should be 'open', 'strict' or 'persist'");
    expect(body.detail[0]?.input).toBe("");
  });
});
