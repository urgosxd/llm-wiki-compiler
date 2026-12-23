/**
 * @file packages/llmwiki-kg/ts/src/core/files/storage.ts
 * @description Storage-path derivation, document-class classification, extension normalisation and
 * writing an upload to disk.
 *
 * Split out of `core/files.ts` as its own unit because it is the only part of
 * the upload core that touches the filesystem and the Python `PurePosixPath`
 * naming rules; keeping it apart leaves the rest of the core trivially pure.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { UPLOAD_DIR } from "./constants.js";

// ---------------------------------------------------------------------------
// Storage paths
// ---------------------------------------------------------------------------

/**
 * The final path component, as `PurePosixPath(filename).name` computes it.
 *
 * Python drops every empty and `.` component and keeps `..`, so `"a/."` is `"a"`
 * while `"a/.."` is `".."`. Reproduced because the stored extension — and
 * therefore `storage_path` — is derived from it.
 */
function finalComponent(filename: string): string {
  const parts = filename.split("/").filter((part) => part !== "" && part !== ".");
  return parts[parts.length - 1] ?? "";
}

/**
 * `PurePosixPath(filename).suffix` — the extension with its leading dot, or `""`.
 *
 * Python's rule is `i = name.rfind("."); return name[i:] if 0 < i < len(name) - 1
 * else ""`, which is why `.hidden`, `foo.`, `..` and `...` all have no suffix
 * while `.a.b` has `.b`. Reimplemented rather than approximated with
 * `path.extname`, whose edge cases differ (`path.extname(".hidden")` is `""` in
 * Node too, but `path.extname("a.")` is `"."` while Python's is `""`).
 */
function posixSuffix(filename: string): string {
  const name = finalComponent(filename);
  const index = name.lastIndexOf(".");
  return index > 0 && index < name.length - 1 ? name.slice(index) : "";
}

/**
 * Builds the relative storage path for an uploaded document.
 *
 * Format: `uploads/{stack_id}/{document_id}{ext}`.
 *
 * The `document_id` in the filename guarantees uniqueness even when two real
 * files share a name; the original filename is preserved in the database column.
 * Measured in `stack_documents.storage_path`:
 * `uploads/20efd96a-…/d1dfd574-….txt`.
 */
export function getStoragePath(
  stackId: string,
  documentId: string,
  filename: string,
): string {
  return `${UPLOAD_DIR}/${stackId}/${documentId}${posixSuffix(filename)}`;
}

// ---------------------------------------------------------------------------
// Extensions and document classes
// ---------------------------------------------------------------------------

/**
 * Canonical form of one extension for comparison: lowercase, leading dot optional, and
 * `markdown` folded to `md`. Returns `""` for an absent extension.
 *
 * @param extension - An extension with or without its leading dot, in any case.
 * @returns The canonical extension without a dot (`"md"`, `"txt"`, …), or `""`.
 */
export function normalizeExtension(extension: string): string {
  const bare = extension.startsWith(".") ? extension.slice(1) : extension;
  const lower = bare.toLowerCase();
  return lower === "markdown" ? "md" : lower;
}

/**
 * The extension of a filename as `posixSuffix` derives it: its leading dot included, raw case, or
 * `""` when the filename has none. Normalise it with {@link normalizeExtension} before comparing.
 *
 * @param filename - The original upload filename.
 * @returns The raw suffix (for example `".MD"`), or `""`.
 */
export function fileExtension(filename: string): string {
  return posixSuffix(filename);
}

/** Which of the two stored-document classes a `storage_path` shape identifies. */
export type DocumentClass = "upload" | "source";

/** A stored row's class and its canonical stored extension (empty when it has none). */
export interface StorageClassification {
  readonly documentClass: DocumentClass;
  readonly storedExtension: string;
}

/**
 * Classifies a stored document from its `stack_documents.storage_path` shape alone.
 *
 * Class I (`"upload"`) is `<UPLOAD_DIR>/<stackId>/<documentId>` optionally followed by ONE `.<suffix>`
 * segment, whose canonical extension is the stored extension. Class II (`"source"`) is every other
 * shape — the storage_path is a source identity, never a file a replacement may write — INCLUDING
 * any future third shape, so a path that merely shares the upload prefix with a subdirectory
 * remainder is never mistaken for an upload.
 *
 * @param storagePath - The stored `stack_documents.storage_path`.
 * @param stackId - The Stack the saved path is expected to name.
 * @param documentId - The document the saved path is expected to name.
 * @returns The row's class and canonical stored extension.
 */
export function classifyStoragePath(
  storagePath: string,
  stackId: string,
  documentId: string,
): StorageClassification {
  const prefix = `${UPLOAD_DIR}/${stackId}/${documentId}`;
  if (!storagePath.startsWith(prefix)) {
    return { documentClass: "source", storedExtension: "" };
  }
  const remainder = storagePath.slice(prefix.length);
  const singleDotSegment =
    remainder.startsWith(".") && remainder.length > 1 && !remainder.includes("/");
  if (remainder === "" || singleDotSegment) {
    return { documentClass: "upload", storedExtension: normalizeExtension(remainder) };
  }
  return { documentClass: "source", storedExtension: "" };
}

/**
 * Writes `data` to `storagePath`, creating parent directories as needed.
 *
 * Paths are relative to the working directory, exactly like the Python
 * `open(path, "wb")`. Overwrites an existing file, which is safe because
 * `document_id` is unique per upload.
 */
export async function writeBytesToStorage(
  data: Uint8Array,
  storagePath: string,
): Promise<void> {
  const path = resolve(process.cwd(), storagePath);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, data);
}
