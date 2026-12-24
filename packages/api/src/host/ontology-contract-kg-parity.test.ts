/**
 * @file packages/api/src/host/ontology-contract-kg-parity.test.ts
 * @description Host-vs-KG parity of the `ontology_contract` parameter (S1, S4d, S7): the 422 body
 * the host writes is KG's own, the repeated-parameter rule is the same last-occurrence rule, and
 * the one place the two deliberately diverge — an ABSENT parameter — is pinned as a decision
 * rather than left to drift.
 *
 * ## Why parity is asserted against KG's parser instead of against a literal
 *
 * The host reuses KG's `OntologyContractQuery` and `toFastApiValidationError`, so a literal here
 * would only re-state what the host currently prints; comparing against `parseIngestRequest`
 * itself is what fails when KG's wording or loc moves and the host stops matching it. The
 * divergence case is the exception on purpose: absent stays `persist` on the host, while the KG
 * parser leaves it unresolved and the Stack seam resolves it — `open` for a Stack that declared an
 * ontology, `strict` for one that declared none (`resolveOntologyContract`). That difference must
 * be a visible assertion, and so must the resolution the parser no longer performs.
 */
import type { IncomingMessage, ServerResponse } from "http";
import { describe, expect, it } from "vitest";
import { settleOntologyContract } from "./api-ontology-contract.js";
import { resolveOntologyContract } from "../../../llmwiki-kg/ts/src/routes/ingest/ontology-contract.js";
import { parseIngestRequest } from "../../../llmwiki-kg/ts/src/routes/ingest/request.js";
import type { IngestParams, IngestRefusal } from "../../../llmwiki-kg/ts/src/routes/ingest/request.js";

/**
 * Run the host's query settlement against one request URL.
 *
 * @param url - Request URL, including the query string.
 * @returns The effective contract, the status written, and the parsed body when one was written.
 */
function host(url: string) {
  let payload = "";
  const res = { statusCode: 0, setHeader: () => res, end: (c?: unknown) => { payload += typeof c === "string" ? c : ""; } };
  const value = settleOntologyContract({ url } as IncomingMessage, res as unknown as ServerResponse);
  return { value, status: res.statusCode, body: payload ? JSON.parse(payload) : undefined };
}

/**
 * Run KG's own request parser over one query object.
 *
 * @param query - The query values Express would hand the KG route.
 * @returns KG's parsed parameters or its refusal, unchanged.
 */
function kg(query: Record<string, unknown>): IngestParams | IngestRefusal {
  const req = { params: { stackId: "00000000-0000-4000-8000-000000000001", doc_id: "00000000-0000-4000-8000-000000000000" }, query } as never;
  return parseIngestRequest(req);
}

describe("host ontology_contract matches KG (S1/S4d)", () => {
  it("422 body equals KG's for invalid and empty values", () => {
    const h1 = host("/api/ingest?ontology_contract=bogus");
    const k1 = kg({ ontology_contract: "bogus" });
    expect(h1.status).toBe(422);
    if (!k1.ok) expect(h1.body).toEqual({ detail: k1.detail });
    const h2 = host("/api/ingest?ontology_contract=");
    const k2 = kg({ ontology_contract: "" });
    expect(h2.status).toBe(422);
    if (!k2.ok) expect(h2.body).toEqual({ detail: k2.detail });
  });

  it("repeated last-wins matches KG (S1)", () => {
    expect(host("/api/ingest?ontology_contract=open&ontology_contract=strict").value).toBe("strict");
    const k = kg({ ontology_contract: ["open", "strict"] });
    expect(k.ok && k.ontologyContract).toBe("strict");
    expect(host("/api/ingest?ontology_contract=bogus&ontology_contract=persist").value).toBe("persist");
  });

  it("documented divergence: absent host=persist, KG resolves open/strict by declaration (S1/S7)", () => {
    expect(host("/api/ingest").value).toBe("persist");
    const k = kg({});
    if (!k.ok) throw new Error("KG refused the empty query");
    // The parser no longer defaults: the Stack seam decides, declared -> open, undeclared -> strict.
    expect(k.ontologyContract).toBeUndefined();
    expect(resolveOntologyContract(k.ontologyContract, true)).toBe("open");
    expect(resolveOntologyContract(k.ontologyContract, false)).toBe("strict");
  });

  it("matches KG for padded, cased and compound invalid values", () => {
    for (const raw of ["BOGUS", " open", "open ", "strict1", "persist,open"]) {
      const h = host(`/api/ingest?ontology_contract=${encodeURIComponent(raw)}`);
      const k = kg({ ontology_contract: raw });
      expect(h.status).toBe(422);
      if (!k.ok) expect(h.body).toEqual({ detail: k.detail });
    }
  });
});
