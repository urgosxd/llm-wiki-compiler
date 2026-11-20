/**
 * The built-in default profile pack.
 *
 * Models the llmwiki layout — `concepts` under wiki/concepts — as a profile pack so
 * the profile-aware pipeline has a baseline to fall back to when no custom
 * `.llmwiki/profile.json` is present. There is ONE page category: the second one,
 * `queries` under wiki/queries, was removed from the wiki dimension
 * (`odd/tasks/wiki-concepts-only.md`, S2), so the default profile no longer declares
 * an entity type for it. The default pipeline keeps raw filesystem stems and does not
 * mint EntityIds (see types.ts).
 */

import { CONCEPTS_DIR } from "../utils/constants.js";
import type { ProfilePack } from "./types.js";

/** The built-in default profile: concepts at its canonical dir, and no other category. */
export const DEFAULT_PROFILE: ProfilePack = {
  schemaVersion: 1,
  profileId: "default",
  displayName: "Default",
  entities: {
    concepts: { directory: CONCEPTS_DIR },
  },
};

/** True when the given profile is the built-in default profile. */
function isDefaultProfile(p: ProfilePack): boolean {
  return p.profileId === "default";
}
