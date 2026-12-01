/**
 * @file packages/llmwiki-kg/ts/src/testing/contradiction-collision.ts
 * @description The ONE definition of the "collision" fixture the contradiction suites store: one
 * subject asserting one predicate of two different objects, with the entities a case can address by
 * name.
 *
 * ## Why it is shared rather than copied
 *
 * Two suites need the same stored shape — the wiki-path boundary suite and the committed-assessment
 * suite — and a copy per file let a change to one (an extra relationship, a renamed type) leave the
 * other silently measuring a different graph. `fallow`'s clone gate reported the duplication the
 * copies had already become; this module is the answer, and both suites now call it.
 *
 * ## Why the type is `MENTIONS` and the entities are named
 *
 * The predicate is what a caller declares EXCLUSIVE (`LLMWIKI_CONTRADICTION_EXCLUSIVE_PREDICATES`),
 * and the edges are only a contradiction once the engine is told that one subject cannot mention two
 * objects at the same time. The names let a case reach ids it cares about (`idOf(ids, "ada")`) without
 * depending on the order the fixture happened to return them in.
 *
 * Fixtures only: nothing here asserts anything, bills anything or writes outside the fixture database
 * the caller supplies.
 */
import type { KgAxisFixture } from "./kg-axis-suite.js";
import { idOf, withKgAxisFixture } from "./kg-axis-suite.js";

/** The relationship type the subject asserts twice, about two different objects. */
export const COLLISION_TYPE = "MENTIONS";

/**
 * Store the collision shape in a fresh Stack and run one case against it.
 *
 * @param slug - Names the fixture Stack, so two cases never share one.
 * @param body - The case: the fixture and the entity ids it stored.
 * @returns Whatever `body` answers.
 */
export async function withCollidingStack<T>(
  slug: string,
  body: (fixture: KgAxisFixture, ids: ReadonlyMap<string, string>) => Promise<T>,
): Promise<T> {
  return await withKgAxisFixture(slug, async (fixture) => {
    await fixture.ontology({ entityTypes: ["PERSON"], relationshipTypes: [COLLISION_TYPE] });
    const ids = await fixture.namedEntities([
      { name: "ada", type: "PERSON" },
      { name: "grace", type: "PERSON" },
      { name: "alan", type: "PERSON" },
    ]);
    await fixture.relationships([idOf(ids, "ada"), idOf(ids, "grace"), idOf(ids, "alan")], [
      [COLLISION_TYPE, 0, 1],
      [COLLISION_TYPE, 0, 2],
    ]);
    return await body(fixture, ids);
  });
}
