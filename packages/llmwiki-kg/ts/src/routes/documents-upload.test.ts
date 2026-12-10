/**
 * @file packages/llmwiki-kg/ts/src/routes/documents-upload.test.ts
 * @description `POST .../documents`: the stored record, idempotency and truncation.
 */

import { describe, expect, it, beforeEach } from "vitest";
import request from "supertest";
import { BOUNDARY, UPLOAD_RESPONSE_KEYS, buildApp, countFixtureDocuments, database, deleteFixtureRows, expectOracleTimestamp, expectStoredUpload, field, fixtureStoragePaths, insertStack, rawMultipart, refusedBoundsUploads, responseKeys, skipReason, tick, uniqueDomain, useDomainPrefix } from "./documents-harness.js";

import { sql } from "drizzle-orm";

import { getStoragePath } from "../core/files.js";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
useDomainPrefix("upload");

/** The real Office Open XML fixture, resolved from this file rather than the cwd. */
const STRUCTURE_DOCX = fileURLToPath(
  new URL("../../../../../test/fixtures/documents/structure.docx", import.meta.url),
);

describe.skipIf(skipReason !== false)("documents upload (live database)", () => {
      beforeEach(deleteFixtureRows);

      it("POST /stacks/:stackId/documents answers 201 with the oracle field set and order", async () => {
        const app = buildApp();
        const stackId = await insertStack(uniqueDomain("upload"));

        const response = await request(app)
          .post(`/stacks/${stackId}/documents`)
          .attach("file", Buffer.from("hello documents world\n"), {
            filename: "probe1.txt",
            contentType: "text/plain",
          });

        expect(response.status).toBe(201);
        expect(responseKeys(response.text)).toEqual([...UPLOAD_RESPONSE_KEYS]);

        const body: unknown = response.body;
        expect(field(body, "stack_id")).toBe(stackId);
        expect(field(body, "filename")).toBe("probe1.txt");
        expect(field(body, "size_bytes")).toBe(22);
        expect(field(body, "content_type")).toBe("text/plain");
        // SHA-256 hex of the exact uploaded bytes.
        expect(field(body, "source_hash")).toBe(
          "7045ce681c23cdfe1be71e0483b3e2e8bdd762b353d87bbd46433d3870ed9712",
        );
        expect(field(body, "truncated")).toBe(false);
        expect(field(body, "original_length")).toBeNull();
        expect(field(body, "audit")).toBeNull();
        expectOracleTimestamp(field(body, "ingested_at"));
        expect(String(field(body, "id"))).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        );
      });

      it("re-uploading a forgotten document's bytes REVIVES the row and serves it again", async () => {
        const app = buildApp();
        const stackId = await insertStack(uniqueDomain("upload-revive"));
        const content = Buffer.from("bytes a source left behind\n");

        const first = await request(app)
          .post(`/stacks/${stackId}/documents`)
          .attach("file", content, { filename: "revive.txt", contentType: "text/plain" });
        expect(first.status).toBe(201);
        const documentId = String(field(first.body, "id"));

        // The row is CLOSED by a forget, which keeps it (S21e) — so the bytes still occupy their
        // identity, and `GET` on that id answers 404.
        await database().execute(sql`
          update stack_documents set forgotten_at = now()
          where stack_id = ${stackId} and id = ${documentId}::uuid
        `);
        expect((await request(app).get(`/stacks/${stackId}/documents/${documentId}`)).status).toBe(404);

        const again = await request(app)
          .post(`/stacks/${stackId}/documents`)
          .attach("file", content, { filename: "revive-again.txt", contentType: "text/plain" });

        // The same bytes are back, so the row is back: 201 with the SAME id, and the document read
        // serves it again. Answering 201 with a forgotten id — which `GET` then 404s — is the defect
        // this case closes.
        expect(again.status).toBe(201);
        expect(field(again.body, "id")).toBe(documentId);
        expect(await countFixtureDocuments()).toBe(1);

        const served = await request(app).get(`/stacks/${stackId}/documents/${documentId}`);
        expect(served.status).toBe(200);
        expect(field(served.body, "id")).toBe(documentId);
      });

      it("POST is idempotent by content hash and does not create a second row", async () => {
        const app = buildApp();
        const stackId = await insertStack(uniqueDomain("idem"));
        const content = Buffer.from("duplicate content\n");

        const first = await request(app)
          .post(`/stacks/${stackId}/documents`)
          .attach("file", content, { filename: "dupA.txt", contentType: "text/plain" });
        expect(first.status).toBe(201);

        // Same bytes, different filename: the stored record — filename included —
        // is the one already in the table.
        const second = await request(app)
          .post(`/stacks/${stackId}/documents`)
          .attach("file", content, { filename: "dupB.txt", contentType: "text/plain" });

        expect(second.status).toBe(201);
        expect(second.body).toEqual(first.body);
        expect(field(second.body, "filename")).toBe("dupA.txt");
        expect(await countFixtureDocuments()).toBe(1);

        // The same bytes in a *different* stack are a different document.
        const otherStackId = await insertStack(uniqueDomain("idem-other"));
        await tick();
        const elsewhere = await request(app)
          .post(`/stacks/${otherStackId}/documents`)
          .attach("file", content, { filename: "dupA.txt", contentType: "text/plain" });

        expect(elsewhere.status).toBe(201);
        expect(field(elsewhere.body, "id")).not.toBe(field(first.body, "id"));
        expect(field(elsewhere.body, "stack_id")).toBe(otherStackId);
        expect(await countFixtureDocuments()).toBe(2);
      });

      it("POST writes the bytes to uploads/{stack_id}/{document_id}{ext}", async () => {
        const app = buildApp();
        const stackId = await insertStack(uniqueDomain("storage"));
        const bytes = Buffer.from("stored bytes\n");

        const response = await request(app)
          .post(`/stacks/${stackId}/documents`)
          .attach("file", bytes, { filename: "notes.txt", contentType: "text/plain" });
        expect(response.status).toBe(201);

        const documentId = String(field(response.body, "id"));
        const expected = getStoragePath(stackId, documentId, "notes.txt");
        expect(expected).toBe(`uploads/${stackId}/${documentId}.txt`);

        const stored = await readFile(resolve(process.cwd(), expected));
        expect(stored.equals(bytes)).toBe(true);
      });

      it("POST reports content_type null and the fallback filename", async () => {
        const app = buildApp();
        const stackId = await insertStack(uniqueDomain("meta"));

        // Hand-built parts: superagent always sends a Content-Type for an
        // attachment, and drops a `filename=""` parameter entirely, so both
        // measured cases below have to be spelled out as raw multipart.
        const noContentType = await request(app)
          .post(`/stacks/${stackId}/documents`)
          .set("content-type", `multipart/form-data; boundary=${BOUNDARY}`)
          .send(
            rawMultipart(
              `Content-Disposition: form-data; name="file"; filename="noct.txt"`,
              "no content type\n",
            ),
          );
        expect(noContentType.status).toBe(201);
        expect(field(noContentType.body, "content_type")).toBeNull();
        expect(field(noContentType.body, "filename")).toBe("noct.txt");

        await tick();
        const emptyFilename = await request(app)
          .post(`/stacks/${stackId}/documents`)
          .set("content-type", `multipart/form-data; boundary=${BOUNDARY}`)
          .send(
            rawMultipart(
              `Content-Disposition: form-data; name="file"; filename=""`,
              "fe bytes\n",
            ),
          );
        expect(emptyFilename.status).toBe(201);
        // Measured: `file.filename or "unknown"`.
        expect(field(emptyFilename.body, "filename")).toBe("unknown");
      });

      it("POST flags truncation for text content past MAX_EXTRACTION_CHARS", async () => {
        const app = buildApp();
        const stackId = await insertStack(uniqueDomain("trunc"));

        const atLimit = await request(app)
          .post(`/stacks/${stackId}/documents`)
          .attach("file", Buffer.from("y".repeat(500_000)), { filename: "exact.txt" });
        expect(atLimit.status).toBe(201);
        expect(field(atLimit.body, "truncated")).toBe(false);
        expect(field(atLimit.body, "original_length")).toBeNull();

        await tick();
        const overLimit = await request(app)
          .post(`/stacks/${stackId}/documents`)
          .attach("file", Buffer.from("x".repeat(500_001)), { filename: "trunc.txt" });
        expect(overLimit.status).toBe(201);
        expect(field(overLimit.body, "truncated")).toBe(true);
        expect(field(overLimit.body, "original_length")).toBe(500_001);

        // Binary content is not truncation-checked at upload time.
        await tick();
        const binary = await request(app)
          .post(`/stacks/${stackId}/documents`)
          .attach("file", Buffer.from([0xff, 0xfe, 0x00, 0x01]), {
            filename: "bin.bin",
            contentType: "application/octet-stream",
          });
        expect(binary.status).toBe(201);
        expect(field(binary.body, "truncated")).toBe(false);
        expect(field(binary.body, "original_length")).toBeNull();
      });

      it("POST answers text_extractable true for content this surface can read", async () => {
        const app = buildApp();
        const stackId = await insertStack(uniqueDomain("signal-text"));

        const response = await request(app)
          .post(`/stacks/${stackId}/documents`)
          .attach("file", Buffer.from("readable text\n"), {
            filename: "readable.md",
            contentType: "text/markdown",
          });

        expect(response.status).toBe(201);
        // The upload answer is the oracle's ten keys plus the signal, last.
        await expectStoredUpload(response, true);
        // Nothing else about the answer moved.
        expect(field(response.body, "filename")).toBe("readable.md");
      });

      it("POST reports text_extractable true for a DOCX, which ingest now converts", async () => {
        const app = buildApp();
        const stackId = await insertStack(uniqueDomain("signal-docx"));

        const response = await request(app)
          .post(`/stacks/${stackId}/documents`)
          .attach("file", await readFile(STRUCTURE_DOCX), {
            filename: "structure.docx",
            contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          });

        // Two routes, one answer: the upload signal and the ingest decoder share
        // `hasExtractableText`, so a DOCX cannot be "readable" here and 415 there.
        await expectStoredUpload(response, true);
        expect(field(response.body, "filename")).toBe("structure.docx");
      });

      it("POST reports text_extractable true for ZIP-signature bytes, the signature-level answer", async () => {
        const app = buildApp();
        const stackId = await insertStack(uniqueDomain("signal-zip"));
        // A ZIP signature followed by bytes that are not UTF-8 (a real archive's body
        // looks like this) and are not a readable archive either. The predicate answers
        // at SIGNATURE level: `false` is definitive, while `true` here means the ingest
        // surface WILL ATTEMPT DOCX extraction and can still refuse this file with 415
        // (see `ingest-failures.test.ts`).
        const corrupt = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0xfe, 0x80, 0x81]);

        const response = await request(app)
          .post(`/stacks/${stackId}/documents`)
          .attach("file", corrupt, {
            filename: "corrupt.docx",
            contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          });

        expect(response.status).toBe(201);
        // The `true` here is SIGNATURE-level: `false` is definitive, while `true` means the
        // ingest surface will attempt the conversion and can still refuse this file with 415.
        await expectStoredUpload(response, true);
      });

      it("POST still stores binary content, reporting text_extractable false", async () => {
        const app = buildApp();
        const stackId = await insertStack(uniqueDomain("signal-binary"));
        const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x01]);

        const response = await request(app)
          .post(`/stacks/${stackId}/documents`)
          .attach("file", bytes, {
            filename: "opaque.bin",
            contentType: "application/octet-stream",
          });

        // An honest report, not a refusal: same status, same key set.
        await expectStoredUpload(response, false);

        // The row IS stored, and so are its bytes.
        const paths = await fixtureStoragePaths();
        expect(paths).toHaveLength(1);
        const stored = await readFile(resolve(process.cwd(), paths[0] ?? ""));
        expect(stored.equals(bytes)).toBe(true);
      });

      it("a refused upload leaves no document row and no stored bytes behind", async () => {
        const app = buildApp();
        const stackId = await insertStack(uniqueDomain("signal-refused"));

        await refusedBoundsUploads(app, stackId);

        // The new signal must not have turned either refusal into a write.
        expect(await countFixtureDocuments()).toBe(0);
        expect(await fixtureStoragePaths()).toEqual([]);
      });
  },
);
