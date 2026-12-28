/**
 * @file packages/llmwiki-kg/ts/src/core/lint/prose-contradiction-rule.ts
 * @description The rule id a prose contradiction finding names, declared in one place so the
 * catalogues that classify every rule never retype the string.
 *
 * ## Why the id lives in a module of its own
 *
 * The prose detector is judged by the semantic engine against a wiki page's claim and the source
 * span its citation names, so its finding is not a KG row rule: it carries `class: "prose"`, the
 * tier `provider-judgement` and a `prose` object instead of a class whose table this package reads.
 * The rule id is still one of the ids the lint can serve, so every catalogue that is total over the
 * rule vocabulary has to classify it — the anchor registry (`mcp/accept-finding.ts`), the axis
 * binding (`mcp/rule-axis-binding.ts`), the semantic half of the rule catalogue
 * (`./rule-catalog.ts`) and the censuses beside them.
 *
 * Those catalogues each name the id by THIS constant rather than repeating the literal, and the
 * derived totality pin (`mcp/accept-finding-cycle-rule.test.ts`) reads every exported `KG_*_RULE`
 * constant out of the package's own sources and requires the anchor registry to classify exactly
 * that set. Declaring the id here is therefore what makes a catalogue that forgets the prose rule a
 * failing test instead of a rule that quietly refuses an acceptance at runtime.
 *
 * ## Why it is listed as a SEMANTIC rule and declares no threat default
 *
 * The prose rule is a judgement: the engine answers `contradicted` about a page paragraph and the
 * cited span, and only a confident `contradicted` answer becomes a MEDIUM finding
 * (`odd/tasks/prose-contradiction.md` S3). Its threat is a property of the judgement that produced
 * the finding — always `MEDIUM`, never `HIGH` and never blocking — and not a rule constant, so the
 * id appears in `SEMANTIC_RULE_IDS` and deliberately NOT in `RULE_THREATS`: a default there would
 * be a verdict invented where the producer already stated one.
 *
 * Pure data: one string literal, no I/O, no clock, no environment.
 */

/**
 * The `rule` a prose contradiction finding carries, and the discriminator a consumer reads to tell
 * a prose finding from the KG rules (the finding carries no `findingKind` key).
 */
export const KG_PROSE_CONTRADICTION_RULE = "prose-contradiction";
