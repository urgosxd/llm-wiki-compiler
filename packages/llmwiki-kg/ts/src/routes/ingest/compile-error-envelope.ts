/**
 * @file packages/llmwiki-kg/ts/src/routes/ingest/compile-error-envelope.ts
 * @description The `{error:{code,message}}` envelope and the exact `busy` refusal shared by the
 * whole-stack compile route (`compile-kg.ts`) and the document compile route (`compile.ts`).
 */
import type { Response } from "express";

/** The code a taken compile lock answers with. */
export const COMPILE_BUSY_CODE = "busy";

/** The exact busy sentence the contract spells for a taken compile lock. */
export const COMPILE_BUSY_MESSAGE = "another compile is in progress";

/**
 * Sends the contract error envelope: `{error:{code,message}}`.
 *
 * @param res - The response.
 * @param status - The HTTP status.
 * @param code - The machine token a client branches on.
 * @param message - The human sentence.
 */
export function sendCompileError(
  res: Response,
  status: number,
  code: string,
  message: string,
): void {
  res.status(status).json({ error: { code, message } });
}

/**
 * Sends the one `409 busy` body a held compile lock earns, on both compile routes.
 *
 * @param res - The response.
 */
export function sendCompileBusy(res: Response): void {
  sendCompileError(res, 409, COMPILE_BUSY_CODE, COMPILE_BUSY_MESSAGE);
}
