/**
 * @file packages/llmwiki-kg/ts/src/mcp/accept-finding-cycle-rule.test.ts
 * @description S3, from A10's side: `kg.relationship-cycle` is a rule the lint FIRES and serves,
 * so `accept_finding` must record a decision about it. This is the pin that says so with a real
 * cycle in a real Stack.
 *
 * ## Why this case is worth a file of its own
 *
 * A10's rotation-invariant cycle key made a cycle one finding with one id — and an id nobody could
 * accept is a correct identifier with no use. `RULE_ANCHORS` classified the six rule constants one
 * earlier unit imported, and `kg.relationship-cycle` was not among them: a served cycle finding
 * answered `unsupported_finding_rule:kg.relationship-cycle` while the store it was addressed to sat
 * there ready to record it. The registry, not the store, was wrong.
 *
 * So the case is behavioural and not structural: it stores the graph A10 needs, reads the report
 * the detector actually serves, hands that report's own id to the surface an agent calls, and
 * requires the acceptance the store then holds. A registry-level assertion would have passed while
 * this failed.
 *
 * ## Why the assertion is the whole payload and not only `outcome`
 *
 * S3 fixes the pair of counts: an accepted finding leaves `findingCount` at the report's own length
 * — accepting never changes what the detector found — and answers `acceptedCount` as the Stack's
 * stored total after its insert, so `acceptedCount + 1` holds literally. A case that checked
 * `outcome` alone would pass against a surface that wrote nothing and said it had.
 *
 * ## Why the stored row is read with SQL instead of through the store
 *
 * A case that asked the store whether the store had written something would agree with itself. The
 * row is read straight from `kg_finding_acceptances`, scoped to this Stack, and the count is the
 * store's exported reader — one direct read and one public count, so the acceptance is confirmed
 * from both sides of the write.
 *
 * ## Why the registry's totality is guarded HERE as well
 *
 * The behavioural case above proves the rule that was missing an entry is now classified. It cannot
 * prove that no OTHER rule the lint can fire is missing one, and that is the defect in its general
 * form: `RULE_ANCHORS` was total over the six constants one earlier unit happened to import while
 * the package exported eight. So the second case derives the exported `KG_*_RULE` set from the
 * package's own sources and requires the registry's key set to be exactly that set — a fifteenth rule
 * nobody registers fails at build time instead of refusing a served finding at runtime.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { createTransactionRunner } from "../db.js";
import { countAcceptances } from "../core/lint/finding-acceptances.js";
import { persistContradictionFindings } from "../core/lint/contradiction-store.js";
import type { ContradictionFindingInput } from "../core/lint/contradiction-store.js";
import { lintKgStack } from "../core/lint/lint-stack.js";
import { KG_PROSE_CONTRADICTION_RULE } from "../core/lint/prose-contradiction-rule.js";
import { KG_SEMANTIC_TYPE_MISMATCH_RULE } from "../core/lint/semantic-contradiction.js";
import {
  KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE,
  KG_ORPHAN_ENTITY_RULE,
} from "../core/lint/orphan-entity.js";
import {
  KG_RELATIONSHIP_CYCLE_RULE,
  KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE,
  KG_RELATIONSHIP_REQUIRED_MISSING_RULE,
} from "../core/rdf/rules.js";
import { payloadOf } from "../mcp-harness.js";
import {
  SERVICE_ROWS,
  idOf,
  serviceCycle,
  withKgAxisFixture,
  type KgAxisFixture,
} from "../testing/kg-axis-suite.js";
import { RULE_ANCHORS, acceptFinding, anchorOf } from "./accept-finding.js";

/** The rule id this file is about, pinned VERBATIM beside the module's own constant. */
const PINNED_RULE = "kg.relationship-cycle";

/** The declared acyclic relationship type the cycle is stored under. */
const TYPE = "DEPENDS_ON";

/** A declaration that makes A10 measurable: exactly one relationship type is acyclic. */
const ACYCLIC_ONTOLOGY = {
  entityTypes: ["SERVICE"],
  relationshipTypes: [TYPE],
  acyclicRelationshipTypes: [TYPE],
};

/** `a→b→c→a`: one cycle of the declared acyclic type, stored as the edges state it. */
const THREE_CYCLE = serviceCycle(TYPE);

/** The seven keys every answer carries, in the order the payload interface declares them. */
const PAYLOAD_KEYS = [
  "outcome",
  "findingId",
  "rule",
  "reason",
  "findingCount",
  "acceptedCount",
  "message",
] as const;

/** One served finding, narrowed to the fields this surface is allowed to know. */
interface ServedFinding {
  /** The rule the finding was raised by, as the report spells it. */
  readonly rule: string;
  /** The id `deriveFindingId` stamped on it — the only value that crosses to the writer. */
  readonly id: string;
}

/** The answer the tool gives, as this file reads it. */
interface Answer {
  readonly outcome: string;
  readonly findingId: string;
  readonly rule: string | null;
  readonly reason: string;
  readonly findingCount: number;
  readonly acceptedCount: number;
  readonly message: string;
}

/** One answer, plus the result's own `isError` flag read through the protocol's union. */
interface ToolAnswer {
  readonly flagged: boolean | undefined;
  readonly payload: Answer;
}

/**
 * Store the graph A10 fires on: the declaration, the three services and the three edges.
 *
 * @param fixture - The fixture Stack to write through.
 */
async function seedCycle(fixture: KgAxisFixture): Promise<void> {
  await fixture.ontology(ACYCLIC_ONTOLOGY);
  const ids = await fixture.namedEntities(SERVICE_ROWS);
  await fixture.relationships(
    [idOf(ids, "service a"), idOf(ids, "service b"), idOf(ids, "service c")],
    THREE_CYCLE,
  );
}

/**
 * The acceptance rows this Stack holds, read straight from the table.
 *
 * @param fixture - The fixture Stack whose rows are read.
 * @returns The finding id and rule of every stored acceptance, ordered by finding id.
 */
async function storedAcceptances(
  fixture: KgAxisFixture,
): Promise<readonly { readonly finding_id: string; readonly rule: string }[]> {
  return await fixture.client<{ finding_id: string; rule: string }[]>`
    select finding_id, rule
    from kg_finding_acceptances
    where stack_id = ${fixture.stackId}
    order by finding_id`;
}

/** One tool result as this case reads it: the payload, and whether the result was flagged. */
function toolAnswer(result: unknown): ToolAnswer {
  const flagged = (result as { isError?: boolean | undefined }).isError;
  return { flagged, payload: payloadOf(result) as Answer };
}

/** This package's `ts/src` root: the tree every rule constant is declared in. */
const SRC_ROOT = fileURLToPath(new URL("../", import.meta.url));

/**
 * An exported rule constant's declaration: the name, then the literal it is declared with.
 *
 * The optional annotation between the name and `=` is tolerated because a rule may state its type,
 * and `KG_<SOMETHING>_RULE` is the name pattern this package already holds itself to: the registry
 * is keyed by those constants and by nothing else, so that is the set totality is about.
 */
const RULE_DECLARATION = /^export const (KG_[A-Z0-9_]+_RULE)\b[^=\n]*=\s*"([^"]+)"/gm;

/**
 * Every rule id the package exports, DERIVED from its sources rather than restated here.
 *
 * A second hand-written list would be a list that can drift in parallel with the registry, which is
 * exactly the defect this file exists to catch. So the set is read off the files the constants are
 * declared in — every production `.ts` under `ts/src` — and the registry is compared with what is
 * actually there. Sources on disk rather than an import of every module because that is all this
 * needs: the constants are string literals, and importing the whole tree would load the pool.
 *
 * @returns The rule ids, sorted, deduplicated.
 */
function exportedRuleIds(): string[] {
  const ids = new Set<string>();
  for (const entry of readdirSync(SRC_ROOT, { recursive: true }) as string[]) {
    if (!entry.endsWith(".ts") || entry.endsWith(".test.ts")) continue;
    for (const match of readFileSync(join(SRC_ROOT, entry), "utf8").matchAll(RULE_DECLARATION)) {
      const value = match[2];
      if (value !== undefined) ids.add(value);
    }
  }
  return [...ids].sort();
}

describe("RULE_ANCHORS — totality against every rule the lint exports", () => {
  it("classifies exactly the rule constants the package exports, each with the anchor it needs", () => {
    // The registry's type is `Readonly<Record<RuleId, RuleAnchor>>` where `RuleId` is the rule
    // constants, so a rule added to that union without an entry is a COMPILE error and
    // `tsc --noEmit` is half the guard. The union is hand-written, so it cannot notice a rule whose
    // module nobody opened: this case is the other half, and it derives the set from the package's
    // own sources instead of restating it.
    const exported = exportedRuleIds();
    // The derivation saw real constants and not an empty directory: the two rules this file names
    // for other reasons are in the set it found.
    expect(exported).toContain(KG_RELATIONSHIP_CYCLE_RULE);
    expect(exported).toContain(KG_ORPHAN_ENTITY_RULE);
    expect(Object.keys(RULE_ANCHORS).sort()).toEqual(exported);
    // `anchor` and `why` are kept as the record of which row anchor a rule would have needed, and
    // `rowAnchored` names the rules whose subject resolves to a stored row. It no longer decides
    // whether an acceptance is possible: that is the store's business, keyed by finding id.
    for (const rule of exported) {
      const entry = anchorOf(rule);
      expect(entry, `${rule} has no registry entry`).toBeDefined();
      expect(entry?.anchor, `${rule} states no anchor`).not.toBe("");
      expect(entry?.why, `${rule} states no reason`).not.toBe("");
    }
    const rowAnchored = exported.filter((rule) => anchorOf(rule)?.rowAnchored === true);
    // Five rules, and no sixth: the orphan rule's subject is an entity name, so is its
    // rejected-only sibling's — the two differ in which state they report, never in what they name
    // — the type-mismatch rule's subject is one too, and so are both cardinality rules', which name
    // the entity that holds the wrong count and differ only in which count is wrong.
    // All five are display names several rows of a Stack may carry. Every other subject is a pair,
    // a type value, a path or the declaration itself.
    expect(rowAnchored).toEqual([
      KG_ORPHAN_ENTITY_RULE,
      KG_ORPHAN_ENTITY_REJECTED_ONLY_RULE,
      KG_RELATIONSHIP_MAX_COUNT_EXCEEDED_RULE,
      KG_RELATIONSHIP_REQUIRED_MISSING_RULE,
      KG_SEMANTIC_TYPE_MISMATCH_RULE,
    ]);
  });
});

describe("RULE_ANCHORS — the prose rule a prose finding carries", () => {
  it("classifies it as a non-row anchor and accepts a stored prose finding by its id", async () => {
    await withKgAxisFixture("accept-prose-rule", async (fixture) => {
      const finding: ContradictionFindingInput = {
        id: "kgf:1111222233334444",
        rule: KG_PROSE_CONTRADICTION_RULE,
        severity: "warning",
        threat: "MEDIUM",
        tier: "provider-judgement",
        class: "prose",
        subject: '["concept-page",7,"doc.md",1,2,"abc"]',
        message: "the claim on concept-page contradicts the span doc.md names",
        classification: "contradicted",
        severityBand: "moderate",
        prose: { page: "concept-page", line: 7, citation: "doc.md:1-2" },
      };
      await createTransactionRunner(fixture.db)((tx) =>
        persistContradictionFindings(tx, fixture.stackId, [finding], "ev1:0000000000000000"),
      );

      const answer = toolAnswer(
        await acceptFinding(
          { stackId: fixture.stackId, findingId: finding.id },
          { database: fixture.db },
        ),
      );

      const anchor = anchorOf(KG_PROSE_CONTRADICTION_RULE);
      expect(anchor?.rowAnchored).toBe(false);
      expect(anchor?.anchor.trim()).not.toBe("");
      expect(anchor?.why.trim()).not.toBe("");
      expect(answer.flagged).toBeUndefined();
      expect(answer.payload.outcome).toBe("accepted");
      expect(answer.payload.rule).toBe(KG_PROSE_CONTRADICTION_RULE);
    });
  });
});

describe("accept_finding — a cycle finding the lint serves is acceptable (S3, A10)", () => {
  it("records the decision for a served kg.relationship-cycle finding, and the store holds it", async () => {
    await withKgAxisFixture("accept-cycle-rule", async (fixture) => {
      await seedCycle(fixture);

      // The report the detector serves, read through the aggregate entry point `lint_kg` uses.
      const report = await lintKgStack(fixture.db, fixture.stackId);
      const cycle: ServedFinding | undefined = report.findings.find(
        (finding) => finding.rule === KG_RELATIONSHIP_CYCLE_RULE,
      );
      // The fixture's own claim: a real cycle of a type the declaration calls acyclic fires A10.
      expect(cycle, "the fixture stored no cycle for A10 to report").toBeDefined();
      const findingId = cycle?.id ?? "";

      const answer = toolAnswer(
        await acceptFinding({ stackId: fixture.stackId, findingId }, { database: fixture.db }),
      );

      // S3, in full: `accepted`, the report's own unfiltered length, and the Stack's total.
      expect(answer.flagged).toBeUndefined();
      expect(Object.keys(answer.payload)).toEqual([...PAYLOAD_KEYS]);
      // The reason first, so a refusal states WHICH refusal in the failure message.
      expect(answer.payload.reason).toBe("accepted");
      expect(answer.payload.outcome).toBe("accepted");
      expect(answer.payload.rule).toBe(PINNED_RULE);
      expect(answer.payload.findingId).toBe(findingId);
      expect(answer.payload.findingCount).toBe(report.findings.length);
      expect(answer.payload.acceptedCount).toBe(1);

      // Both sides of the write: the exported count, and the row itself.
      expect(await countAcceptances(fixture.db, fixture.stackId)).toBe(1);
      expect(await storedAcceptances(fixture)).toEqual([
        { finding_id: findingId, rule: PINNED_RULE },
      ]);
    });
  });
});
