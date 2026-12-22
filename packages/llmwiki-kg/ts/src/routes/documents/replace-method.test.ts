/**
 * @file packages/llmwiki-kg/ts/src/routes/documents/replace-method.test.ts
 * @description The method axis of the item path: adding `PUT` must not move the `405 Allow` the path
 * already answered.
 *
 * `resolvePathMatch` remembers the FIRST route whose path matches and whose method does not, and
 * reports THAT route's own declared method set — never a union across the path. The item path
 * declares its GET and its DELETE as two separate Express routes, so the first path-matching route is
 * the GET one and the `Allow` for an undeclared method is `GET` alone (the same value the path
 * answered before this route existed). What the new route could have moved is that value, by being
 * registered BEFORE the GET route; registered after it, `PATCH` still answers `405` with `Allow: GET`
 * and the new verb appears in neither.
 *
 * No database: the 405 walk answers before any handler runs, so the app is built with the process
 * defaults and nothing is reached.
 */
import request from "supertest";
import { describe, expect, it } from "vitest";

import { createRequireApiKey } from "../../auth.js";
import { parseConfig } from "../../config.js";
import { withRequestTransaction } from "../../db.js";
import { createApp } from "../../server.js";

/** A value that satisfies every `:param` segment. */
const ID = "00000000-0000-4000-8000-000000000000";

/** The app the host serves: every router mounted, with no key configured. */
function app() {
  return createApp({
    wrap: withRequestTransaction,
    apiKey: createRequireApiKey(parseConfig({})),
  });
}

describe("405 method-not-allowed on the document item path", () => {
  it("still answers allow: GET for a method the item path does not declare", async () => {
    const response = await request(app()).patch(`/stacks/${ID}/documents/${ID}`);
    expect(response.status).toBe(405);
    expect(response.headers["allow"]).toBe("GET");
  });
});
