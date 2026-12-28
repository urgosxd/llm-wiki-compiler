/**
 * @file packages/foundation/src/prose-candidates-port.ts
 * @description The prose-candidates seam: the cited prose claims of a Stack's wiki pages, carried
 * from the wiki dimension into the KG semantic engine without either dimension naming the other.
 *
 * ## Why the seam is declared here and not in a dimension
 *
 * The reader that turns `wiki.pages` claims into candidates needs `wiki.pages` and
 * `wiki.source_documents`, and the consumer that judges them is the KG semantic engine
 * (`packages/llmwiki-kg/ts/src/core/semantic/`). The topology forbids `wiki -> kg` and `kg -> wiki`
 * in both directions (`eslint.config.mjs`, `scripts/eslint-rules/dimension-boundary.mjs`), while
 * both sides may import `@repo/foundation`. So the candidate value and the request that asks for
 * them are declared HERE, beside the same pattern `dimensions-port.ts`, `providers.ts` and
 * `contradiction-key.ts` already follow: what crosses the boundary is data, supplied from above.
 *
 * ## A port is passed, never installed
 *
 * There is deliberately no module-level singleton, no setter, no mutable default and no ambient
 * `process.env` read. The reason is the one `dimensions-port.ts` states: a port installed by side
 * effect lets two callers in one process — a test, a CLI subcommand, an MCP server — observe each
 * other's registration or observe nothing, with no way to report the difference. Every field here
 * is `readonly`, and a request states the `stackId` and the change-set gate itself; nothing is
 * inferred from the environment.
 *
 * ## Absence is the named no-op default, not a loud refusal
 *
 * The two precedents in this tree answer absence differently: `requireDimensionsPort` refuses
 * loudly because an empty dimension set silently writes nothing, while `noWikiCorpus`
 * (`packages/llmwiki-kg/ts/src/routes/documents/replace-wiki-source.ts:70`) is the explicit
 * no-op default because the standalone KG container is provisioned from the KG-only schema and has
 * no wiki schema at all. This seam follows the second precedent: a deployment with no wiki claim
 * corpus is a real shape, not a misconfiguration, and its honest answer is "no candidates". So
 * {@link noProseCandidates} is the default and {@link resolveProseCandidatesPort} applies it when a
 * caller receives no port. The trade-off is stated rather than hidden: a host that DOES have a wiki
 * corpus and forgets to inject the reader looks like a Stack with zero claims, which is why the
 * composition root owns the injection (the same root that already joins the dimensions).
 *
 * ## The change-set gate is a required field with no absent meaning
 *
 * Q7 approved compile-time detection with change-set gating plus an explicit whole-corpus audit.
 * An optional field where absence meant "all pages" would let a caller that lost its change set
 * read — and later pay for — the whole corpus without saying so. The gate is therefore a union
 * with two named scopes: `changed` names the pages a compile touched, `all` is how the explicit
 * audit states its whole-corpus pass.
 *
 * ## One pair fingerprint, derived once
 *
 * {@link proseCandidateClaimHash} is the sha256 of `claimText + spanText`, first sixteen hex
 * characters — the same bytes `packages/wiki/src/eval/citation-support.ts` derives as its pair
 * `claimHash`. It lives beside the port for the reason `contradiction-key.ts` gives: the wiki side
 * mints the value and the KG side dedupes on it, and a second spelling of "the same pair" would
 * either pay for one pair twice or merge two different ones. Pure and deterministic:
 * `node:crypto` and nothing else.
 */
import { createHash } from "node:crypto";

/** Hex characters kept from the sha256 digest of a claim × span pair. */
const CLAIM_HASH_HEX_LENGTH = 16;

/**
 * Which pages one pass may read candidates from.
 *
 * `changed` is the compile-time gate: only pages the compile touched may yield candidates.
 * `all` is the explicitly named whole-corpus pass (the backfill audit). There is no absent form.
 */
export type ProseCandidatesChangeSet =
  | { readonly scope: "all" }
  | { readonly scope: "changed"; readonly pageSlugs: readonly string[] };

/**
 * One read request: the Stack whose claim corpus is read and the gate that narrows it.
 *
 * `stackId` is required, so no caller relies on an ambient tenant; the gate is required for the
 * reason the file header states.
 */
export interface ProseCandidatesRequest {
  /** The Stack whose wiki pages and source documents are read. */
  readonly stackId: string;
  /** The change-set gate that decides which pages may yield candidates. */
  readonly changeSet: ProseCandidatesChangeSet;
}

/**
 * One cited prose claim, with the exact source fragment its citation points at.
 *
 * Every field is a fact read from stored rows: nothing here is judged, and no field carries a
 * vendor answer. `spanText` is the fragment sliced from the cited document, so the later judge
 * compares prose against the cited lines and never against free text (S2).
 */
export interface ProseCandidate {
  /** The page slug the claim came from (`wiki.pages.slug`). */
  readonly pageSlug: string;
  /** 1-based line inside the page body where the claim paragraph's first text character sits. */
  readonly pageLine: number;
  /** `wiki.pages.source_identity`; `null` when the page names no source. */
  readonly pageSourceIdentity: string | null;
  /** The claim paragraph with its citation markers removed and its edges trimmed. */
  readonly claimText: string;
  /** The pair fingerprint ({@link proseCandidateClaimHash}), the KG side's dedupe key. */
  readonly claimHash: string;
  /** The cited source FILENAME as written in the citation (e.g. `notes.md`). */
  readonly citedFile: string;
  /** The raw marker interior the citation was written as (e.g. `notes.md:5-6`). */
  readonly citation: string;
  /** 1-based first line of the cited span, over the raw source content. */
  readonly lineStart: number;
  /** 1-based last line of the cited span, inclusive. */
  readonly lineEnd: number;
  /** The exact cited fragment (`wiki.source_documents.content` lines `lineStart..lineEnd`). */
  readonly spanText: string;
  /** `wiki.source_documents.source_identity` of the cited document. */
  readonly citedSourceIdentity: string;
  /** `wiki.source_documents.content_hash` of the cited document: cache key material. */
  readonly contentHash: string;
}

/**
 * The capability that answers one {@link ProseCandidatesRequest}.
 *
 * Implemented by the wiki dimension's reader and received by the KG semantic engine's caller as a
 * parameter. The port reads only: it emits no finding, persists nothing and calls no vendor.
 */
export interface ProseCandidatesPort {
  /**
   * Read the candidates the request's Stack and gate allow.
   *
   * @param request - The Stack and the change-set gate.
   * @returns The candidates, in the implementation's deterministic order; empty when none exist or
   *   the implementation is the no-op default.
   */
  read(request: ProseCandidatesRequest): Promise<readonly ProseCandidate[]>;
}

/**
 * The named no-op default: a deployment with no wiki claim corpus answers zero candidates.
 *
 * Frozen because it is shared by every caller that received no port, and the request is not read
 * at all: there is no corpus to gate, so every gating shape answers the same empty list.
 */
export const noProseCandidates: ProseCandidatesPort = Object.freeze({
  read: (): Promise<readonly ProseCandidate[]> => Promise.resolve([]),
});

/**
 * Take the port a caller received, or the named no-op default when it received none.
 *
 * @param port - The injected port, or `undefined` when the deployment holds no wiki corpus.
 * @returns The same port, or {@link noProseCandidates}.
 */
export function resolveProseCandidatesPort(
  port: ProseCandidatesPort | undefined,
): ProseCandidatesPort {
  return port ?? noProseCandidates;
}

/**
 * The pair fingerprint of one claim × span candidate.
 *
 * Lowercase hex, sixteen characters of the sha256 over `claimText + spanText`, byte-identical to
 * the pair hash the citation-support judge derives (`hashPair` in
 * `packages/wiki/src/eval/citation-support.ts`). The separator is none, as in that precedent: the
 * pair is claim text followed by span text, and both sides derive the same bytes from the same two
 * strings.
 *
 * @param claimText - The claim paragraph without citation markers.
 * @param spanText - The exact cited source fragment.
 * @returns The sixteen-hex fingerprint.
 */
export function proseCandidateClaimHash(claimText: string, spanText: string): string {
  return createHash("sha256")
    .update(claimText + spanText, "utf8")
    .digest("hex")
    .slice(0, CLAIM_HASH_HEX_LENGTH);
}
